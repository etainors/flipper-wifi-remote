// Job runner and HTTP API of the Wi-Fi tools (recon.h).

#include "recon.h"

#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_wifi.h>

#include "../config.h"
#include "../log.h"
#include "jobs.h"
#include "tools.h"

namespace recon {
namespace {

constexpr int kHistory = 4;            // finished jobs whose results can still be fetched
constexpr uint32_t kLeaveDelayMs = 800;  // lets the HTTP answer and the "leaving" message go out first

struct Record {
    uint32_t id = 0;
    const JobType* type = nullptr;
    const char* state = "";  // running, done, failed, stopped
    int leaves = 0;          // seconds off the network, 0 = stays connected
    uint32_t started = 0, ended = 0;
    Ctx* ctx = nullptr;      // owns params, result, blob
    String result;           // serialized result once finished
    uint32_t blob_read = 0;  // millis() of the last download of its file
};

Hooks g_hooks{};
SessionFn g_session = nullptr;
SemaphoreHandle_t g_lock = nullptr;
Record g_jobs[kHistory];  // g_jobs[0] is the newest
uint32_t g_next_id = 1;
volatile bool g_running = false;
volatile bool g_radio_busy = false;

struct Locker {
    Locker() { xSemaphoreTake(g_lock, portMAX_DELAY); }
    ~Locker() { xSemaphoreGive(g_lock); }
};

String to_string(const JsonDocument& doc) {
    String out;
    serializeJson(doc, out);
    return out;
}

void send(AsyncWebServerRequest* req, int code, const JsonDocument& doc) {
    req->send(code, "application/json", to_string(doc));
}

void send_error(AsyncWebServerRequest* req, int code, const char* error) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = error;
    send(req, code, doc);
}

void emit(JsonDocument& doc) {
    doc["type"] = "recon";
    if (g_hooks.notify) g_hooks.notify(to_string(doc));
}

void emit_state(const Record& r, const char* state, int seconds = -1) {
    JsonDocument doc;
    doc["job_id"] = r.id;  // not "id": that would look like the answer to a WebSocket request
    doc["job"] = r.type->name;
    doc["state"] = state;
    if (seconds >= 0) doc["seconds"] = seconds;
    emit(doc);
}

Record* find(uint32_t id) {
    for (auto& r : g_jobs) {
        if (r.id && r.id == id) return &r;
    }
    return nullptr;
}

void free_record(Record& r) {
    if (r.ctx) {
        if (r.ctx->blob) free(r.ctx->blob);
        delete r.ctx;
    }
    r = Record();
}

void summary(const Record& r, JsonObject o) {
    o["id"] = r.id;
    o["job"] = r.type->name;
    o["state"] = r.state;
    o["progress"] = r.ctx ? r.ctx->progress : 0;
    o["offline_s"] = r.leaves;
    uint32_t end = r.ended ? r.ended : millis();
    o["elapsed_ms"] = end - r.started;
    if (r.ctx && r.ctx->error.length()) o["error"] = r.ctx->error;
    if (r.ctx && r.ctx->blob_len) o["blob"] = r.ctx->blob_name;
}

void job_task(void* arg) {
    Record* r = static_cast<Record*>(arg);
    Ctx& c = *r->ctx;
    if (r->leaves > 0) {
        emit_state(*r, "leaving", r->leaves);
        delay(kLeaveDelayMs);
        logf("recon: job %lu (%s) leaves the network for up to %d s", (unsigned long)r->id, r->type->name, r->leaves);
        g_radio_busy = true;
        c.on_network = false;
        g_hooks.leave_network();
        c.deadline = millis() + r->leaves * 1000UL;
    } else {
        c.deadline = millis() + r->type->max_seconds * 1000UL;
    }
    r->type->run(c);
    if (r->leaves > 0) {
        esp_wifi_set_promiscuous(false);  // in case the tool returned early
        g_hooks.rejoin_network();
        c.on_network = true;
        g_radio_busy = false;
        logf("recon: job %lu back on the network side", (unsigned long)r->id);
    }
    {
        Locker l;
        r->ended = millis();
        r->state = c.error.length() ? "failed" : c.stop ? "stopped" : "done";
        serializeJson(c.result, r->result);
        c.result.clear();
        c.params.clear();
    }
    logf("recon: job %lu (%s) %s in %lu ms", (unsigned long)r->id, r->type->name, r->state,
         (unsigned long)(r->ended - r->started));
    emit_state(*r, r->state);
    g_running = false;
    vTaskDelete(nullptr);
}

bool authorized(AsyncWebServerRequest* req, bool need_enabled = true) {
    if (g_session(req) < 0) {
        send_error(req, 401, "login required");
        return false;
    }
    if (need_enabled && !enabled()) {
        send_error(req, 403, "Wi-Fi tools are switched off (Settings)");
        return false;
    }
    return true;
}

String param(AsyncWebServerRequest* req, const char* name) {
    const AsyncWebParameter* p = req->getParam(name, true);
    if (!p) p = req->getParam(name, false);
    return p ? p->value() : String();
}

void handle_status(AsyncWebServerRequest* req) {
    if (!authorized(req, false)) return;
    JsonDocument doc;
    doc["ok"] = true;
    doc["enabled"] = enabled();
    doc["running"] = g_running;
    doc["radio_busy"] = g_radio_busy;
    doc["psram_free"] = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    doc["heap_free"] = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    JsonObject net = doc["network"].to<JsonObject>();
    net["mode"] = own_ap_mode() ? "ap" : "client";
    mac_info(net);
    net["connected"] = station_connected();
    net["channel"] = home_channel();
    if (!own_ap_mode()) {
        net["rssi"] = WiFi.RSSI();
        net["ip"] = WiFi.localIP().toString();
        net["netmask"] = WiFi.subnetMask().toString();
        net["gateway"] = WiFi.gatewayIP().toString();
        net["bssid"] = WiFi.BSSIDstr();
    }
    doc["temperature_c"] = chip_temperature();
    doc["log_entries"] = log_count();
    doc["uptime_ms"] = millis();
    list_jobs(doc["tools"].to<JsonArray>());
    JsonArray jobs = doc["jobs"].to<JsonArray>();
    Locker l;
    for (const auto& r : g_jobs) {
        if (r.id) summary(r, jobs.add<JsonObject>());
    }
    {
        JsonObject lr = doc["last_restart"].to<JsonObject>();
        lr["reason"] = reset_reason_name();
        String prev = log_previous();
        if (prev.length()) lr["log"] = prev;
    }
    send(req, 200, doc);
}

void handle_enable(AsyncWebServerRequest* req) {
    if (!authorized(req, false)) return;
    String v = param(req, "enabled");
    if (v != "0" && v != "1") return send_error(req, 400, "enabled must be 0 or 1");
    if (v == "0") stop_current();
    config::set_recon(v == "1");
    JsonDocument doc;
    doc["ok"] = true;
    doc["enabled"] = enabled();
    send(req, 200, doc);
}

void handle_start(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    const JobType* type = find_job(param(req, "job").c_str());
    if (!type) return send_error(req, 400, "unknown job");
    Ctx* ctx = new Ctx();
    String params = param(req, "params");
    if (params.length() && deserializeJson(ctx->params, params)) {
        delete ctx;
        return send_error(req, 400, "params: bad JSON");
    }
    String why;
    int leaves = type->leaves(ctx->params, why);
    if (leaves < 0) {
        delete ctx;
        return send_error(req, 400, why.length() ? why.c_str() : "bad parameters");
    }
    if (leaves > 0 && g_hooks.may_leave && !g_hooks.may_leave()) {
        delete ctx;
        return send_error(req, 409, "a new firmware is still confirming itself; try again in a minute");
    }
    Record* r;
    {
        Locker l;
        if (g_running) {
            delete ctx;
            return send_error(req, 409, "another job is running");
        }
        free_record(g_jobs[kHistory - 1]);
        // Captures take a lot of PSRAM: drop files nobody fetched in the last minute (a download of the
        // largest one takes well under that).
        for (auto& old : g_jobs) {
            if (!old.ended || !old.ctx || !old.ctx->blob) continue;
            uint32_t last = old.blob_read > old.ended ? old.blob_read : old.ended;
            if (millis() - last < 60000) continue;
            free(old.ctx->blob);
            old.ctx->blob = nullptr;
            old.ctx->blob_len = 0;
        }
        for (int i = kHistory - 1; i > 0; i--) {
            g_jobs[i] = g_jobs[i - 1];
            g_jobs[i - 1] = Record();
        }
        r = &g_jobs[0];
        r->id = g_next_id++;
        r->type = type;
        r->state = "running";
        r->leaves = leaves;
        r->started = millis();
        r->ctx = ctx;
        ctx->id = r->id;
        g_running = true;
    }
    // Stack: scans and parsers keep their tables on the heap.
    if (xTaskCreate(job_task, "recon", 8192, r, 2, nullptr) != pdPASS) {
        Locker l;
        r->state = "failed";
        r->ended = millis();
        ctx->error = "out of memory";
        g_running = false;
        return send_error(req, 500, "out of memory");
    }
    logf("recon: job %lu (%s) started", (unsigned long)r->id, type->name);
    JsonDocument doc;
    doc["ok"] = true;
    doc["id"] = r->id;
    doc["job"] = type->name;
    doc["offline_s"] = leaves;
    send(req, 200, doc);
}

void handle_job(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    uint32_t id = param(req, "id").toInt();
    JsonDocument doc;
    String result;
    {
        Locker l;
        Record* r = find(id);
        if (!r) return send_error(req, 404, "no such job (only the last few are kept)");
        doc["ok"] = true;
        summary(*r, doc.to<JsonObject>());
        doc["ok"] = true;
        if (r->ended) result = r->result;
    }
    String out = to_string(doc);
    if (result.length()) {
        out.remove(out.length() - 1);  // splice the stored result in without parsing it again
        out += ",\"result\":";
        out += result;
        out += '}';
    }
    req->send(200, "application/json", out);
}

void handle_blob(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    uint32_t id = param(req, "id").toInt();
    Locker l;
    Record* r = find(id);
    if (!r || !r->ended || !r->ctx || !r->ctx->blob_len) return send_error(req, 404, "no file for this job");
    // The record (and its blob) stays until four more jobs ran; the response streams from it.
    const uint8_t* data = r->ctx->blob;
    size_t len = r->ctx->blob_len;
    r->blob_read = millis();
    AsyncWebServerResponse* res = req->beginResponse(
        r->ctx->blob_type, len, [data, len](uint8_t* buf, size_t max, size_t index) -> size_t {
            size_t n = len - index < max ? len - index : max;
            memcpy(buf, data + index, n);
            return n;
        });
    res->addHeader("Content-Disposition", String("attachment; filename=\"") + r->ctx->blob_name + "\"");
    req->send(res);
}

void handle_stop(AsyncWebServerRequest* req) {
    if (!authorized(req, false)) return;
    stop_current();
    JsonDocument doc;
    doc["ok"] = true;
    send(req, 200, doc);
}

// Sighting log as CSV, oldest first (the browser turns uptime into wall-clock time).
void handle_log(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    AsyncWebServerResponse* res = req->beginChunkedResponse(
        "text/csv", [](uint8_t* buf, size_t max, size_t index) -> size_t {
            // State across calls: next line index and the part of a line that did not fit.
            static size_t next = 0;
            static String pending;
            if (index == 0) {
                next = 0;
                pending = "uptime_ms,bssid,ssid,channel,rssi,auth\n";
            }
            size_t n = 0;
            while (n < max) {
                if (!pending.length() && !log_line(next++, pending)) break;
                size_t take = pending.length() < max - n ? pending.length() : max - n;
                memcpy(buf + n, pending.c_str(), take);
                n += take;
                pending.remove(0, take);
            }
            return n;
        });
    res->addHeader("X-Board-Uptime", String(millis()));
    req->send(res);
}

void handle_log_clear(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    log_clear();
    JsonDocument doc;
    doc["ok"] = true;
    send(req, 200, doc);
}

void handle_rssi(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    JsonDocument doc;
    doc["ok"] = true;
    rssi_history(doc);
    send(req, 200, doc);
}

void handle_wol(AsyncWebServerRequest* req) {
    if (!authorized(req)) return;
    String why;
    if (!wol_send(param(req, "mac").c_str(), why)) return send_error(req, 400, why.c_str());
    JsonDocument doc;
    doc["ok"] = true;
    send(req, 200, doc);
}

}  // namespace

void Ctx::event(JsonDocument& doc) {
    if (!on_network) return;
    doc["job_id"] = id;
    doc["state"] = "event";
    emit(doc);
}

void begin(const Hooks& hooks) {
    g_hooks = hooks;
    g_lock = xSemaphoreCreateMutex();
}

void add_routes(AsyncWebServer* server, SessionFn session) {
    g_session = session;
    server->on("/api/recon/enable", HTTP_POST, handle_enable);
    server->on("/api/recon/start", HTTP_POST, handle_start);
    server->on("/api/recon/job", HTTP_GET, handle_job);
    server->on("/api/recon/blob", HTTP_GET, handle_blob);
    server->on("/api/recon/stop", HTTP_POST, handle_stop);
    server->on("/api/recon/log/clear", HTTP_POST, handle_log_clear);  // before its prefix "/api/recon/log"
    server->on("/api/recon/log", HTTP_GET, handle_log);
    server->on("/api/recon/rssi", HTTP_GET, handle_rssi);
    server->on("/api/recon/wol", HTTP_POST, handle_wol);
    // Last: the server matches "/api/recon" as a prefix of every path above.
    server->on("/api/recon", HTTP_GET, handle_status);
}

void tick() { rssi_tick(g_radio_busy); }

bool enabled() { return config::get().recon; }
bool radio_busy() { return g_radio_busy; }
bool running() { return g_running; }

void stop_current() {
    Locker l;
    if (g_running && g_jobs[0].ctx) g_jobs[0].ctx->stop = true;
}

float chip_temperature() { return temperatureRead(); }

bool station_connected() { return !g_hooks.own_ap && WiFi.status() == WL_CONNECTED; }
bool own_ap_mode() { return g_hooks.own_ap; }

uint8_t home_channel() {
    uint8_t primary = 0;
    wifi_second_chan_t second;
    if (esp_wifi_get_channel(&primary, &second) != ESP_OK) return 0;
    return primary;
}

}  // namespace recon
