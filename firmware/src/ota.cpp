#include "ota.h"

#include <LittleFS.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <mbedtls/sha256.h>

#include "log.h"
#include "version.h"

// Every image of this firmware carries this string, so an upload can be recognised (and its version read)
// before the board boots it. Uploads without it (e.g. another project's firmware) are refused.
extern "C" __attribute__((used)) const char fwr_image_marker[] = "FWR-IMAGE:flipper-wifi-remote:" FWR_VERSION;

namespace ota {
namespace {

constexpr size_t kPrefixLen = sizeof("FWR-IMAGE:flipper-wifi-remote:") - 1;  // prefix of fwr_image_marker
constexpr size_t kMaxVersion = 24;
constexpr uint32_t kHealthyMs = 10000;   // a new image confirms itself after this long healthy
constexpr uint32_t kConfirmBy = 90000;   // ... and restarts (= rolls back) if that has not happened by then
constexpr size_t kNotifyStep = 64 * 1024;

NotifyFn g_notify = nullptr;
SessionFn g_session = nullptr;
RestartFn g_restart = nullptr;
const esp_partition_t* g_running = nullptr;
bool g_pending = false;   // running image is in ESP_OTA_IMG_PENDING_VERIFY
bool g_confirmed = false;
uint32_t g_healthy_since = 0;

// Finds fwr_image_marker in a byte stream and reads the version after it. The prefix's first character
// does not occur again in it, so a simple restart on mismatch is a correct matcher.
struct Marker {
    size_t matched = 0;
    bool found = false, done = false;
    String version;

    void feed(const uint8_t* p, size_t n) {
        for (size_t i = 0; i < n && !done; i++) {
            char c = (char)p[i];
            if (found) {
                bool ok = isalnum((unsigned char)c) || c == '.' || c == '-';
                if (ok && version.length() < kMaxVersion) version += c;
                else done = true;
            } else if (c == fwr_image_marker[matched]) {
                if (++matched == kPrefixLen) found = true;
            } else {
                matched = c == fwr_image_marker[0] ? 1 : 0;
            }
        }
    }
};

enum Target : uint8_t { TargetFirmware, TargetAssets };
const char* target_name(Target t) { return t == TargetFirmware ? "firmware" : "assets"; }

// The one upload in progress. Only touched from the async_tcp task (request and body callbacks).
struct Upload {
    AsyncWebServerRequest* req = nullptr;
    Target target = TargetFirmware;
    const esp_partition_t* part = nullptr;
    esp_ota_handle_t handle = 0;
    uint8_t* buf = nullptr;  // assets: the whole image, in PSRAM
    size_t done = 0, total = 0, notified = 0;
    String error;            // first error; the rest of the body is ignored
    String expected_sha;     // from the X-Content-SHA256 header, lower-case hex, optional
    mbedtls_sha256_context sha;
    Marker marker;
} g_up;

// Reasons for refusing a request before its body is read (kept in request->_tempObject).
enum Refusal : uint8_t { RefuseNone, RefuseLogin, RefuseBusy, RefuseSize, RefuseSlot, RefusePending };

String json_event(Target t, const char* state, size_t done = 0, size_t total = 0, const char* error = nullptr,
                  bool reboot = false) {
    JsonDocument doc;
    doc["type"] = "ota";
    doc["target"] = target_name(t);
    doc["state"] = state;
    if (total) {
        doc["done"] = done;
        doc["total"] = total;
    }
    if (error) doc["error"] = error;
    if (!strcmp(state, "ok")) doc["reboot"] = reboot;
    String out;
    serializeJson(doc, out);
    return out;
}

void notify(const String& s) {
    if (g_notify) g_notify(s);
}

const esp_partition_t* find_app(const char* label) {
    return esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);
}

// The A/B slot that is not running. Never "other" (second firmware) and never the running one.
const esp_partition_t* inactive_slot() {
    const esp_partition_t* a = find_app("web_a");
    const esp_partition_t* b = find_app("web_b");
    if (!a || !b || !g_running) return nullptr;
    if (g_running->address == a->address) return b;
    if (g_running->address == b->address) return a;
    return nullptr;  // running from somewhere else: refuse rather than guess
}

const esp_partition_t* assets_partition() {
    return esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, "assets");
}

const char* state_name(esp_ota_img_states_t s) {
    switch (s) {
        case ESP_OTA_IMG_NEW: return "new";
        case ESP_OTA_IMG_PENDING_VERIFY: return "pending";
        case ESP_OTA_IMG_VALID: return "valid";
        case ESP_OTA_IMG_INVALID: return "invalid";
        case ESP_OTA_IMG_ABORTED: return "aborted";
        default: return "undefined";
    }
}

const char* slot_state(const esp_partition_t* p) {
    esp_ota_img_states_t s;
    return esp_ota_get_state_partition(p, &s) == ESP_OK ? state_name(s) : "undefined";
}

// Version of the firmware in a slot ("" = no image of this firmware). Cached until the next upload.
String g_other_version;
bool g_other_scanned = false;

String scan_version(const esp_partition_t* p) {
    static uint8_t chunk[4096];
    if (esp_partition_read(p, 0, chunk, 1) != ESP_OK || chunk[0] != 0xE9) return "";  // no app image
    Marker m;
    for (size_t off = 0; off < p->size && !m.done; off += sizeof(chunk)) {
        if (esp_partition_read(p, off, chunk, sizeof(chunk)) != ESP_OK) break;
        m.feed(chunk, sizeof(chunk));
    }
    return m.found ? m.version : "";
}

String hex(const uint8_t* d, size_t n) {
    static const char kHex[] = "0123456789abcdef";
    String s;
    s.reserve(n * 2);
    for (size_t i = 0; i < n; i++) {
        s += kHex[d[i] >> 4];
        s += kHex[d[i] & 15];
    }
    return s;
}

void fail(const char* why) {
    if (!g_up.error.length()) {
        g_up.error = why;
        logf("ota: %s %s", target_name(g_up.target), why);
    }
}

void release() {
    if (g_up.target == TargetFirmware && g_up.handle) esp_ota_abort(g_up.handle);
    if (g_up.buf) free(g_up.buf);
    mbedtls_sha256_free(&g_up.sha);
    g_up.req = nullptr;
    g_up.handle = 0;
    g_up.buf = nullptr;
    g_up.part = nullptr;
}

void send(AsyncWebServerRequest* req, int code, const JsonDocument& doc) {
    String out;
    serializeJson(doc, out);
    req->send(code, "application/json", out);
}

void send_error(AsyncWebServerRequest* req, int code, const char* error) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = error;
    send(req, code, doc);
}

// First body chunk: decide whether to accept the upload.
Refusal start(AsyncWebServerRequest* req, Target t, size_t total, SessionFn session) {
    if (session(req) < 0) return RefuseLogin;
    if (g_up.req) return RefuseBusy;
    const esp_partition_t* part = t == TargetFirmware ? inactive_slot() : assets_partition();
    if (!part) return RefuseSlot;
    if (t == TargetFirmware && g_pending && !g_confirmed) return RefusePending;
    if (!total || total > part->size || (t == TargetAssets && total != part->size)) return RefuseSize;

    g_up = Upload();
    g_up.req = req;
    g_up.target = t;
    g_up.part = part;
    g_up.total = total;
    if (const AsyncWebHeader* h = req->getHeader("X-Content-SHA256")) {
        g_up.expected_sha = h->value();
        g_up.expected_sha.toLowerCase();
    }
    mbedtls_sha256_init(&g_up.sha);
    mbedtls_sha256_starts(&g_up.sha, 0);
    if (t == TargetFirmware) {
        g_other_scanned = false;  // the slot changes from here on, even if the upload fails
        esp_err_t err = esp_ota_begin(part, OTA_WITH_SEQUENTIAL_WRITES, &g_up.handle);
        if (err != ESP_OK) {
            g_up.handle = 0;
            fail(esp_err_to_name(err));
        }
    } else {
        g_up.buf = static_cast<uint8_t*>(ps_malloc(total));
        if (!g_up.buf) fail("out of memory");
    }
    req->onDisconnect([req]() {
        if (g_up.req != req) return;
        logf("ota: %s upload cut off at %u of %u bytes", target_name(g_up.target), (unsigned)g_up.done,
             (unsigned)g_up.total);
        notify(json_event(g_up.target, "error", 0, 0, "upload cut off"));
        release();
    });
    logf("ota: %s upload of %u bytes into %s", target_name(t), (unsigned)total, part->label);
    notify(json_event(t, "writing", 0, total));
    return RefuseNone;
}

void on_body(AsyncWebServerRequest* req, Target t, uint8_t* data, size_t len, size_t index, size_t total,
             SessionFn session) {
    if (index == 0 && g_up.req != req) {
        Refusal r = start(req, t, total, session);
        if (r != RefuseNone) {
            if (!req->_tempObject) req->_tempObject = malloc(1);
            if (req->_tempObject) *static_cast<uint8_t*>(req->_tempObject) = r;
            return;
        }
    }
    if (g_up.req != req) return;
    if (index != g_up.done) fail("out of order");
    if (g_up.error.length()) return;
    if (g_up.done + len > g_up.total) {
        fail("too long");
        return;
    }
    mbedtls_sha256_update(&g_up.sha, data, len);
    if (t == TargetFirmware) {
        g_up.marker.feed(data, len);
        esp_err_t err = esp_ota_write(g_up.handle, data, len);
        if (err != ESP_OK) fail(esp_err_to_name(err));
    } else {
        memcpy(g_up.buf + g_up.done, data, len);
    }
    g_up.done += len;
    if (g_up.done - g_up.notified >= kNotifyStep && g_up.done < g_up.total) {
        g_up.notified = g_up.done;
        notify(json_event(t, "writing", g_up.done, g_up.total));
    }
}

// Whole image received and SHA-256 checked: make it live.
bool commit_firmware(JsonDocument& doc) {
    if (!g_up.marker.found) {
        fail("not a flipper-wifi-remote image");
        return false;
    }
    esp_err_t err = esp_ota_end(g_up.handle);  // checks the image: segments, checksum and appended SHA-256
    g_up.handle = 0;
    if (err != ESP_OK) {
        fail(err == ESP_ERR_OTA_VALIDATE_FAILED ? "image is not valid" : esp_err_to_name(err));
        return false;
    }
    err = esp_ota_set_boot_partition(g_up.part);
    if (err != ESP_OK) {
        fail(esp_err_to_name(err));
        return false;
    }
    doc["slot"] = g_up.part->label;
    doc["version"] = g_up.marker.version;
    g_other_scanned = false;
    logf("ota: firmware %s written to %s, restarting into it", g_up.marker.version.c_str(), g_up.part->label);
    return true;
}

bool commit_assets() {
    if (memcmp(g_up.buf + 8, "littlefs", 8) != 0) {  // LittleFS superblock in block 0
        fail("not a LittleFS image");
        return false;
    }
    // The async_tcp task is not watched by the task watchdog (AsyncTCP built without it), so erasing
    // 320 KB here only pauses the web server for a moment.
    LittleFS.end();
    esp_err_t err = esp_partition_erase_range(g_up.part, 0, g_up.part->size);
    if (err == ESP_OK) err = esp_partition_write(g_up.part, 0, g_up.buf, g_up.total);
    bool mounted = LittleFS.begin(false, "/littlefs", 10, "assets");
    if (err != ESP_OK) {
        fail(esp_err_to_name(err));
        return false;
    }
    if (!mounted) {
        fail("written, but the file system does not mount");
        return false;
    }
    logf("ota: web assets replaced (%u bytes)", (unsigned)g_up.total);
    return true;
}

void on_request(AsyncWebServerRequest* req, Target t) {
    if (g_up.req != req) {
        if (g_session(req) < 0) return send_error(req, 401, "login required");
        uint8_t r = req->_tempObject ? *static_cast<uint8_t*>(req->_tempObject) : RefuseSize;
        switch (r) {
            case RefuseLogin: return send_error(req, 401, "login required");
            case RefuseBusy: return send_error(req, 409, "another upload is in progress");
            case RefuseSlot: return send_error(req, 500, "no slot to write to");
            case RefusePending:
                return send_error(req, 409, "the running firmware has not confirmed itself yet, try again shortly");
            default:
                return send_error(req, 400, t == TargetAssets ? "image size must match the assets partition"
                                                              : "image size does not fit the slot");
        }
    }
    JsonDocument doc;
    if (!g_up.error.length() && g_up.done != g_up.total) fail("upload incomplete");
    if (!g_up.error.length()) {
        notify(json_event(t, "verifying", g_up.done, g_up.total));
        uint8_t digest[32];
        mbedtls_sha256_finish(&g_up.sha, digest);
        String got = hex(digest, sizeof(digest));
        doc["sha256"] = got;
        if (g_up.expected_sha.length() && g_up.expected_sha != got) fail("sha256 mismatch");
    }
    bool ok = !g_up.error.length() && (t == TargetFirmware ? commit_firmware(doc) : commit_assets());
    doc["ok"] = ok;
    doc["target"] = target_name(t);
    doc["reboot"] = ok && t == TargetFirmware;
    if (!ok) doc["error"] = g_up.error;
    String error = g_up.error;
    release();
    notify(ok ? json_event(t, "ok", 0, 0, nullptr, t == TargetFirmware)
              : json_event(t, "error", 0, 0, error.c_str()));
    send(req, ok ? 200 : 400, doc);
    if (ok && t == TargetFirmware && g_restart) g_restart(1500);
}

}  // namespace

void begin(NotifyFn notify_fn, RestartFn restart_fn) {
    g_notify = notify_fn;
    g_restart = restart_fn;
    g_running = esp_ota_get_running_partition();
    esp_ota_img_states_t s;
    g_pending = esp_ota_get_state_partition(g_running, &s) == ESP_OK && s == ESP_OTA_IMG_PENDING_VERIFY;
    const esp_partition_t* bad = esp_ota_get_last_invalid_partition();
    logf("ota: running %s from %s (%s)%s%s", FWR_VERSION, g_running ? g_running->label : "?",
         g_running ? slot_state(g_running) : "?", bad ? ", rolled back from " : "", bad ? bad->label : "");
}

void tick(bool healthy) {
    if (!g_pending || g_confirmed) return;
#ifdef FWR_NEVER_CONFIRM
    healthy = false;  // test build: behave like an image that never gets healthy
#endif
    uint32_t now = millis();
    if (!healthy) {
        g_healthy_since = 0;
    } else if (!g_healthy_since) {
        g_healthy_since = now ? now : 1;
    } else if (now - g_healthy_since >= kHealthyMs) {
        esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
        g_confirmed = err == ESP_OK;
        logf("ota: new firmware confirmed in %s (%s)", g_running->label, esp_err_to_name(err));
        return;
    }
    static bool restarting = false;
    if (now > kConfirmBy && !restarting) {
        restarting = true;
        logf("ota: not healthy after %lu s, restarting to roll back", (unsigned long)(kConfirmBy / 1000));
        if (g_restart) g_restart(100);
    }
}

bool uploading() { return g_up.req != nullptr; }

bool pending_verify() { return g_pending && !g_confirmed; }

const char* running_slot() { return g_running ? g_running->label : "?"; }

void describe(JsonObject out) {
    out["version"] = FWR_VERSION;
    out["running"] = running_slot();
    out["state"] = pending_verify() ? "pending" : g_running ? slot_state(g_running) : "undefined";
    const esp_partition_t* boot = esp_ota_get_boot_partition();
    out["boot"] = boot ? boot->label : "?";
    const esp_partition_t* other = inactive_slot();
    if (other) {
        if (!g_other_scanned) {
            g_other_version = scan_version(other);
            g_other_scanned = true;
        }
        JsonObject o = out["other"].to<JsonObject>();
        o["slot"] = other->label;
        o["state"] = slot_state(other);
        if (g_other_version.length()) o["version"] = g_other_version;
        else o["version"] = nullptr;
    }
    const esp_partition_t* bad = esp_ota_get_last_invalid_partition();
    if (bad) out["rolled_back_from"] = bad->label;
    else out["rolled_back_from"] = nullptr;
    out["rollback_possible"] = esp_ota_check_rollback_is_possible();
    if (const esp_partition_t* a = assets_partition()) out["assets_size"] = a->size;
    out["busy"] = g_up.req != nullptr;
    out["uptime_ms"] = millis();  // tells a fresh boot from the image that was running before
}

void add_routes(AsyncWebServer* server, SessionFn session) {
    g_session = session;
    server->on("/api/ota", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (g_session(req) < 0) return send_error(req, 401, "login required");
        JsonDocument doc;
        describe(doc.to<JsonObject>());
        doc["ok"] = true;
        send(req, 200, doc);
    });
    server->on(
        "/api/ota/firmware", HTTP_POST, [](AsyncWebServerRequest* req) { on_request(req, TargetFirmware); },
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            on_body(req, TargetFirmware, data, len, index, total, g_session);
        });
    server->on(
        "/api/ota/assets", HTTP_POST, [](AsyncWebServerRequest* req) { on_request(req, TargetAssets); }, nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            on_body(req, TargetAssets, data, len, index, total, g_session);
        });
}

}  // namespace ota

// Arduino's start-up code would otherwise mark a new image valid before setup() even runs.
extern "C" bool verifyRollbackLater() { return true; }
