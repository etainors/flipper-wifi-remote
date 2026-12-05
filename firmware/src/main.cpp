// flipper-wifi-remote firmware for the Flipper Zero Wi-Fi Dev Board (ESP32-S2).
//
// Serves the web app from the "assets" partition and forwards raw RPC bytes between one logged-in
// browser (WebSocket /ws, the controller) and the Flipper, which it reaches through the Expansion Module
// protocol on the GPIO header. Other logged-in browsers may watch as viewers. The JSON control channel is
// the same as the desktop bridge's (docs/PROTOCOL.md section 2).
//
// Settings live in NVS. The board either joins a Wi-Fi network (client mode) or opens its own access point
// (access point mode). Without settings, or when the saved network does not work, it opens a
// password-protected setup access point with a captive setup page; that password is shown on the Flipper's
// screen.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <DNSServer.h>
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <LittleFS.h>
#include <WiFi.h>
#include <esp_random.h>

#include "auth.h"
#include "config.h"
#include "expansion.h"
#include "led.h"
#include "log.h"
#include "ota.h"
#include "recon/recon.h"
#include "setup_screen.h"
#include "version.h"

namespace {

constexpr const char* kVersion = FWR_VERSION;
constexpr const char* kProtobuf = "0.25";

// UART0 of the ESP32-S2 is wired to the Flipper's USART (GPIO header pins 13 TX / 14 RX).
constexpr int kUart = 0;
constexpr int kTxPin = 43;  // to the Flipper's RX (pin 14)
constexpr int kRxPin = 44;  // from the Flipper's TX (pin 13)
constexpr uint32_t kBaud = 921600;  // measured: 1000000 stable, 1500000 fails (ARCHITECTURE §4)
constexpr uint32_t kMinBaud = 9600, kMaxBaud = 4000000;  // range the Flipper accepts

constexpr int kBootButton = 0;                        // BOOT button: hold 5 s for a factory reset
constexpr uint32_t kFactoryResetMs = 5000;
constexpr uint32_t kConnectWaitMs = 20000;            // at boot: give the saved network this long
constexpr uint32_t kOfflineRebootMs = 3 * 60 * 1000;  // normal mode: reboot (and maybe set up) after this
constexpr uint32_t kSetupRetryMs = 60000;             // setup mode: retry the saved network this often
constexpr uint32_t kAuthWaitMs = 15000;               // close WebSockets that do not log in
const IPAddress kApIp(192, 168, 4, 1);

AsyncWebServer* server = nullptr;
AsyncWebSocket ws("/ws");
DNSServer dns;

bool g_setup_mode = false;
bool g_own_ap = false;  // access point mode: the board's own network, set up by the user
String g_ap_ssid, g_ap_password;
volatile uint32_t g_restart_at = 0;  // millis() at which to reboot, 0 = no reboot pending
bool g_screen_shown = false;         // setup info is on the Flipper's screen
bool g_screen_closed = false;        // closed for this boot (key press, phone joined, timeout)
bool g_screen_forced = false;        // BOOT was pressed: show even while a phone is on the access point
uint32_t g_screen_shown_at = 0;
uint32_t g_backlight_at = 0;         // last backlight nudge; key events right after it are our own
constexpr uint32_t kScreenMaxMs = 5 * 60 * 1000;

// WebSocket peers. A peer that has not logged in yet has role RoleNone and is closed after kAuthWaitMs.
// One logged-in peer is the controller (its binary messages reach the Flipper); the others are viewers,
// which receive the Flipper's RPC bytes and statuses but whose binary messages are dropped. A controller
// that is taken over becomes a viewer. When the controller leaves, the most recent viewer is promoted.
enum Role : uint8_t { RoleNone, RoleController, RoleViewer };
struct Peer {
    uint32_t id;     // WebSocket client id, 0 = free
    uint32_t since;  // millis() at connect (login timeout)
    uint32_t order;  // increases each time the peer becomes a viewer: the highest is promoted first
    int slot;        // login slot, -1 before login
    Role role;
};
constexpr int kMaxPeers = 5;  // e.g. one controller, three viewers, one logging in
Peer g_peers[kMaxPeers];
uint32_t g_order = 0;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

volatile uint32_t g_active = 0;  // id of the controlling WebSocket client, 0 = none

// ------------------------------------------------------------------------------------------ JSON ----

String to_string(const JsonDocument& doc) {
    String out;
    serializeJson(doc, out);
    return out;
}

String status_json(bool flipper, bool rpc, const char* reason, const char* role = nullptr) {
    JsonDocument doc;
    doc["type"] = "status";
    doc["flipper"] = flipper;
    doc["rpc"] = rpc;
    if (reason && *reason) doc["reason"] = reason;
    if (role) doc["role"] = role;
    return to_string(doc);
}

String hello_json() {
    JsonDocument doc;
    doc["type"] = "hello";
    doc["backend"] = "wifi-board";
    doc["version"] = kVersion;
    doc["protobuf"] = kProtobuf;
    JsonObject caps = doc["caps"].to<JsonObject>();
    caps["cli"] = "helper";
    caps["auth"] = "password";
    caps["ota"] = true;  // POST /api/ota/firmware and /api/ota/assets (docs/PROTOCOL.md §2.4)
    caps["tx_window"] = expansion::tx_size();  // the web app asks "txfree" before sending more
    caps["recon"] = recon::enabled();          // Wi-Fi tools (docs/PROTOCOL.md §2.5)
    caps["board_led"] = true;                  // GET/POST /api/led (docs/PROTOCOL.md §2.4)
    return to_string(doc);
}

void send_error(AsyncWebSocketClient* client, JsonVariantConst id, const char* error) {
    JsonDocument doc;
    doc["type"] = "error";
    if (!id.isNull()) doc["id"] = id;
    doc["error"] = error;
    client->text(to_string(doc));
}

void send_json(AsyncWebServerRequest* request, int code, const JsonDocument& doc) {
    request->send(code, "application/json", to_string(doc));
}

void send_fail(AsyncWebServerRequest* request, int code, const char* error) {
    JsonDocument doc;
    doc["ok"] = false;
    doc["error"] = error;
    send_json(request, code, doc);
}

// ------------------------------------------------------------------------------------- WebSocket ----

// All Peer helpers expect g_mux to be held.
Peer* peer_find(uint32_t id) {
    for (auto& p : g_peers) {
        if (p.id && p.id == id) return &p;
    }
    return nullptr;
}

Peer* newest_viewer() {
    Peer* best = nullptr;
    for (auto& p : g_peers) {
        if (p.id && p.role == RoleViewer && (!best || p.order > best->order)) best = &p;
    }
    return best;
}

const char* role_name(uint32_t id) { return id == g_active ? "controller" : "viewer"; }

// resetting: the RPC session is restarted right after, so it is reported down already. Otherwise a new
// controller could send into the old session (e.g. start its screen stream) before the restart.
void status_to(uint32_t id, const char* reason, bool resetting = false) {
    bool rpc = expansion::rpc_up() && !resetting;
    ws.text(id, status_json(expansion::flipper_up(), rpc, reason, role_name(id)));
}

// New connection: false if the peer table is full.
bool peer_add(uint32_t id) {
    bool ok = false;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) {
        if (!p.id) {
            p = {id, millis(), 0, -1, RoleNone};
            ok = true;
            break;
        }
    }
    portEXIT_CRITICAL(&g_mux);
    return ok;
}

// Makes `id` the controller. The previous controller (if any) becomes a viewer and is returned.
uint32_t make_controller(uint32_t id) {
    portENTER_CRITICAL(&g_mux);
    uint32_t old = g_active;
    if (old == id) old = 0;
    if (Peer* p = peer_find(old)) {
        p->role = RoleViewer;
        p->order = ++g_order;
    }
    if (Peer* p = peer_find(id)) p->role = RoleController;
    g_active = id;
    portEXIT_CRITICAL(&g_mux);
    return old;
}

// `id` is now the controller; `old` was demoted to viewer. Both learn it, then the RPC session is reset
// so that the new controller starts clean (statuses go to everyone).
void announce_control(uint32_t id, uint32_t old, const char* reason) {
    logf("ws: client %lu in control (%s)", (unsigned long)id, reason);
    bool reset = old || g_screen_shown;
    if (old) {
        status_to(old, "taken over", true);
        logf("ws: client %lu taken over, now a viewer", (unsigned long)old);
    }
    status_to(id, reason, reset);
    if (reset) {
        g_screen_shown = false;
        expansion::restart_rpc("reset");
    }
}

// The client logged in. It becomes the controller (taking over any other), unless it asked to watch and
// someone else is in control.
void activate(AsyncWebSocketClient* client, int slot, bool view) {
    uint32_t id = client->id();
    portENTER_CRITICAL(&g_mux);
    Peer* p = peer_find(id);
    if (p) p->slot = slot;
    bool as_viewer = view && g_active && g_active != id;
    if (p && as_viewer && p->role != RoleViewer) {
        p->role = RoleViewer;
        p->order = ++g_order;
    }
    portEXIT_CRITICAL(&g_mux);
    if (as_viewer) {
        logf("ws: client %lu watching", (unsigned long)id);
        status_to(id, "hello");
        return;
    }
    announce_control(id, make_controller(id), "hello");
}

void handle_auth(AsyncWebSocketClient* client, JsonDocument& msg) {
    JsonDocument answer;
    answer["type"] = "auth";
    if (!msg["id"].isNull()) answer["id"] = msg["id"];
    int slot = -1;
    String token;
    uint32_t retry = 0;
    if (msg["token"].is<const char*>()) {
        token = msg["token"].as<const char*>();
        slot = auth::check(token);
        if (slot < 0) answer["error"] = "bad token";
    } else if (msg["password"].is<const char*>()) {
        switch (auth::login(msg["password"].as<const char*>(), token, retry)) {
            case auth::LoginOk: slot = auth::check(token); break;
            case auth::LoginThrottled: answer["error"] = "too many attempts"; answer["retry"] = retry; break;
            case auth::LoginNoPassword: answer["error"] = "not set up"; break;
            default: answer["error"] = "bad password"; break;
        }
    } else {
        answer["error"] = "token or password missing";
    }
    answer["ok"] = slot >= 0;
    if (slot >= 0) answer["token"] = token;
    client->text(to_string(answer));
    if (slot >= 0) activate(client, slot, !strcmp(msg["role"] | "", "viewer"));
}

void handle_text(AsyncWebSocketClient* client, const char* data, size_t len) {
    JsonDocument msg;
    if (deserializeJson(msg, data, len)) {
        send_error(client, JsonVariantConst(), "bad json");
        return;
    }
    const char* type = msg["type"] | "";
    JsonVariantConst id = msg["id"];
    if (!strcmp(type, "auth")) {
        handle_auth(client, msg);
        return;
    }
    portENTER_CRITICAL(&g_mux);
    Peer* p = peer_find(client->id());
    Role role = p ? p->role : RoleNone;
    portEXIT_CRITICAL(&g_mux);
    if (role == RoleNone) {
        if (!id.isNull()) send_error(client, id, "auth required");
    } else if (!strcmp(type, "control")) {
        JsonDocument answer;
        answer["type"] = "control";
        if (!id.isNull()) answer["id"] = id;
        answer["ok"] = true;
        client->text(to_string(answer));
        if (role == RoleViewer) announce_control(client->id(), make_controller(client->id()), "control");
    } else if (role == RoleViewer) {
        if (!id.isNull()) send_error(client, id, "viewer");  // viewers may only ask for control
    } else if (!strcmp(type, "txfree")) {
        JsonDocument answer;
        answer["type"] = "txfree";
        if (!id.isNull()) answer["id"] = id;
        answer["free"] = expansion::tx_free();
        client->text(to_string(answer));
    } else if (!strcmp(type, "cli")) {
        send_error(client, id, "native cli disabled");  // the web app uses the helper FAP instead
    } else if (!id.isNull()) {
        send_error(client, id, "unknown type");
    }
}

void on_ws_event(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType type, void* arg, uint8_t* data,
                 size_t len) {
    switch (type) {
        case WS_EVT_CONNECT:
            client->setCloseClientOnQueueFull(false);
            if (!peer_add(client->id())) {
                logf("ws: client %lu refused, too many connections", (unsigned long)client->id());
                client->close();
                break;
            }
            client->text(hello_json());
            logf("ws: client %lu connected from %s", (unsigned long)client->id(),
                 client->remoteIP().toString().c_str());
            break;
        case WS_EVT_DISCONNECT: {
            uint32_t id = client->id(), promoted = 0;
            bool was_active = false;
            portENTER_CRITICAL(&g_mux);
            if (Peer* p = peer_find(id)) p->id = 0;
            if (g_active == id) {
                was_active = true;
                g_active = 0;
                if (Peer* v = newest_viewer()) {
                    v->role = RoleController;
                    promoted = g_active = v->id;
                }
            }
            portEXIT_CRITICAL(&g_mux);
            if (was_active) {
                logf("ws: client %lu disconnected", (unsigned long)id);
                if (promoted) {
                    logf("ws: viewer %lu promoted", (unsigned long)promoted);
                    status_to(promoted, "promoted", true);  // before the session restart's statuses
                }
                expansion::restart_rpc("client left");
            }
            break;
        }
        case WS_EVT_DATA: {
            auto* info = static_cast<AwsFrameInfo*>(arg);
            if (info->message_opcode == WS_BINARY) {
                // Only the controller's bytes reach the Flipper; viewers' and unauthenticated ones are dropped.
                if (client->id() == g_active) expansion::write(data, len);
            } else if (info->final && info->index == 0 && info->len == len) {
                handle_text(client, reinterpret_cast<const char*>(data), len);
            }
            break;
        }
        default:
            break;
    }
}

void close_unauthenticated() {
    uint32_t now = millis(), late[kMaxPeers];
    int n = 0;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) {
        if (p.id && p.role == RoleNone && now - p.since > kAuthWaitMs) late[n++] = p.id;
    }
    portEXIT_CRITICAL(&g_mux);
    for (int i = 0; i < n; i++) ws.close(late[i]);
}

// Hands the Flipper back to its user: ending the RPC session removes the virtual display.
void close_setup_screen(const char* why) {
    if (!g_screen_shown) return;
    g_screen_shown = false;
    g_screen_closed = true;
    g_screen_forced = false;
    expansion::restart_rpc("setup screen closed");
    logf("setup: screen on the Flipper closed (%s)", why);
}

// Moves events from the Flipper link to the controlling client. Leaves them queued while the client's
// send queue is full, so a slow browser slows the link instead of losing RPC messages.
void pump_events() {
    uint32_t viewers[kMaxPeers];
    int nv = 0;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) {
        if (p.id && p.role == RoleViewer) viewers[nv++] = p.id;
    }
    portEXIT_CRITICAL(&g_mux);
    for (int i = 0; i < 64; i++) {
        uint32_t id = g_active;
        AsyncWebSocketClient* client = id ? ws.client(id) : nullptr;
        if (client && client->queueIsFull()) return;
        expansion::EventType type;
        size_t size;
        const uint8_t* ev = expansion::next_event(&type, &size);
        if (!ev) return;
        if (type == expansion::EventStatus && size >= 1 && !(ev[0] & 2)) g_screen_shown = false;
        bool key = !client && g_screen_shown && type == expansion::EventRpc && millis() - g_backlight_at > 300 &&
                   setup_screen::is_input_event(ev, size);
        String status;
        if (type != expansion::EventRpc && size >= 1) {
            String reason(reinterpret_cast<const char*>(ev + 1), size - 1);
            if (client) client->text(status_json(ev[0] & 1, ev[0] & 2, reason.c_str(), "controller"));
            status = status_json(ev[0] & 1, ev[0] & 2, reason.c_str(), "viewer");
        } else if (client) {
            client->binary(ev, size);
        }
        // Viewers never slow the link down: a viewer whose send queue is full misses whole RPC messages
        // (the stream stays decodable, the next screen frame repairs the picture).
        for (int v = 0; v < nv; v++) {
            AsyncWebSocketClient* c = ws.client(viewers[v]);
            if (!c || viewers[v] == id) continue;
            if (status.length()) c->text(status);
            else if (!c->queueIsFull()) c->binary(ev, size);
        }
        expansion::release(ev);
        if (key) close_setup_screen("key pressed");
    }
}

// Keeps the Flipper's backlight on: the notification service lights it for every input event, including
// injected ones. A lone Release (no Press before it) is dropped by the GUI, so nothing reacts to it.
// Main { command_id = 2, gui_send_input_event_request (23) { key = OK (4), type = RELEASE (1) } }
void backlight_on() {
    static const uint8_t kMsg[] = {0x09, 0x08, 0x02, 0xBA, 0x01, 0x04, 0x08, 0x04, 0x10, 0x01};
    g_backlight_at = millis();
    expansion::write(kMsg, sizeof(kMsg));
}

// Setup mode without a controller: put the access point's name and password on the Flipper's screen.
void show_setup_screen() {
    if (g_screen_shown) {
        if (WiFi.softAPgetStationNum() > 0 && !g_screen_forced) close_setup_screen("a device joined");
        else if (millis() - g_screen_shown_at > kScreenMaxMs) close_setup_screen("timeout");
        else if (millis() - g_backlight_at > 10000) backlight_on();
        return;
    }
    if (!g_setup_mode || g_screen_closed || g_active || !expansion::rpc_up()) return;
    if (WiFi.softAPgetStationNum() > 0 && !g_screen_forced) return;
    static uint8_t msg[setup_screen::kMessageSize];
    size_t size = setup_screen::build(msg, g_ap_ssid.c_str(), g_ap_password.c_str(), "OPEN 192.168.4.1");
    if (expansion::write(msg, size)) {
        g_screen_shown = true;
        g_screen_shown_at = millis();
        backlight_on();
        logf("setup: access point details shown on the Flipper");
    }
}

// Update progress (ota.cpp) goes to every logged-in WebSocket, controller and viewers alike.
void notify_logged_in(const String& json) {
    uint32_t ids[kMaxPeers];
    int n = 0;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) {
        if (p.id && p.role != RoleNone) ids[n++] = p.id;
    }
    portEXIT_CRITICAL(&g_mux);
    for (int i = 0; i < n; i++) ws.text(ids[i], json);
}

void restart_in(uint32_t delay_ms) { g_restart_at = millis() + delay_ms; }

// ------------------------------------------------------------------------------------------ HTTP ----

// Valid session token from "Authorization: Bearer", or -1.
int session(AsyncWebServerRequest* request) {
    const AsyncWebHeader* h = request->getHeader("Authorization");
    return h ? auth::check(auth::bearer(h->value())) : -1;
}

bool require_session(AsyncWebServerRequest* request) {
    if (session(request) >= 0) return true;
    send_fail(request, 401, "login required");
    return false;
}

String form(AsyncWebServerRequest* request, const char* name) {
    const AsyncWebParameter* p = request->getParam(name, true);
    return p ? p->value() : String();
}

void handle_state(AsyncWebServerRequest* request) {
    const config::Settings& s = config::get();
    JsonDocument doc;
    doc["version"] = kVersion;
    doc["mode"] = g_setup_mode ? "setup" : "normal";
    doc["configured"] = config::complete();
    doc["has_admin"] = s.has_admin;
    doc["hostname"] = s.hostname;
    doc["port"] = s.port;
    doc["wifi_mode"] = s.ap_mode ? "ap" : "client";
    doc["has_ap_password"] = s.ap_password.length() > 0;
    bool authed = session(request) >= 0;
    doc["logged_in"] = authed;
    // Network names are only told to someone who may change them.
    if (authed || !s.has_admin) {
        doc["ssid"] = s.ssid;
        doc["ap_ssid"] = s.ap_ssid;
    }
    send_json(request, 200, doc);
}

void handle_login(AsyncWebServerRequest* request) {
    String token;
    uint32_t retry = 0;
    switch (auth::login(form(request, "password"), token, retry)) {
        case auth::LoginOk: {
            JsonDocument doc;
            doc["ok"] = true;
            doc["token"] = token;
            return send_json(request, 200, doc);
        }
        case auth::LoginThrottled: {
            JsonDocument doc;
            doc["ok"] = false;
            doc["error"] = "too many attempts";
            doc["retry"] = retry;
            return send_json(request, 429, doc);
        }
        case auth::LoginNoPassword: return send_fail(request, 409, "not set up");
        default: return send_fail(request, 401, "bad password");
    }
}

void handle_logout(AsyncWebServerRequest* request) {
    const AsyncWebHeader* h = request->getHeader("Authorization");
    int slot = h ? auth::logout(auth::bearer(h->value())) : -1;
    uint32_t ids[kMaxPeers];
    int n = 0;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) {
        if (slot >= 0 && p.id && p.slot == slot) ids[n++] = p.id;
    }
    portEXIT_CRITICAL(&g_mux);
    for (int i = 0; i < n; i++) {  // the controller and any viewer that used this token
        ws.text(ids[i], status_json(true, false, "logged out"));
        ws.close(ids[i]);
    }
    JsonDocument doc;
    doc["ok"] = true;
    send_json(request, 200, doc);
}

// Networks seen by the last scan. A new scan starts when asked (?refresh=1) or when the results are old.
void handle_scan(AsyncWebServerRequest* request) {
    if (!g_setup_mode && !require_session(request)) return;
    static uint32_t done_at = 0;  // when the current results were first seen, 0 = not yet
    int n = WiFi.scanComplete();
    if (n >= 0 && !done_at) done_at = millis();
    bool stale = n >= 0 && millis() - done_at > 30000;
    if (n == WIFI_SCAN_FAILED || stale || (n >= 0 && request->hasParam("refresh"))) {
        WiFi.scanDelete();
        WiFi.scanNetworks(true);
        done_at = 0;
        n = WIFI_SCAN_RUNNING;
    }
    JsonDocument doc;
    if (n == WIFI_SCAN_RUNNING) {
        doc["state"] = "scanning";
        return send_json(request, 200, doc);
    }
    doc["state"] = "done";
    JsonArray list = doc["networks"].to<JsonArray>();
    for (int i = 0; i < n; i++) {
        String ssid = WiFi.SSID(i);
        if (!ssid.length()) continue;  // hidden network
        bool dup = false;
        for (JsonObject o : list) {
            if (ssid == o["ssid"].as<const char*>()) {
                if (WiFi.RSSI(i) > o["rssi"].as<int>()) o["rssi"] = WiFi.RSSI(i);
                dup = true;
            }
        }
        if (dup) continue;
        JsonObject o = list.add<JsonObject>();
        o["ssid"] = ssid;
        o["rssi"] = WiFi.RSSI(i);
        o["secure"] = WiFi.encryptionType(i) != WIFI_AUTH_OPEN;
    }
    send_json(request, 200, doc);
}

void handle_setup(AsyncWebServerRequest* request) {
    const config::Settings& s = config::get();
    if (s.has_admin && session(request) < 0) {
        uint32_t retry = 0;
        switch (auth::verify(form(request, "current_password"), retry)) {
            case auth::LoginOk: break;
            case auth::LoginThrottled: return send_fail(request, 429, "too many attempts, wait a moment");
            default: return send_fail(request, 401, "current admin password is wrong");
        }
    }
    config::Settings n = s;  // fields left empty keep their saved values
    n.ap_mode = form(request, "wifi_mode") == "ap";
    String ssid = form(request, "ssid");
    String wifi_password = form(request, "wifi_password");
    if (ssid.length()) {
        n.ssid = ssid;
        // An empty password keeps the saved one for the same network (open networks: send a new name).
        n.wifi_password = (!wifi_password.length() && ssid == s.ssid) ? s.wifi_password : wifi_password;
    }
    String ap_ssid = form(request, "ap_ssid"), ap_password = form(request, "ap_password");
    if (ap_ssid.length()) n.ap_ssid = ap_ssid;
    if (ap_password.length()) n.ap_password = ap_password;
    String admin = form(request, "admin_password");
    n.hostname = form(request, "hostname");
    n.hostname.toLowerCase();
    long port = form(request, "port").toInt();

    if (!n.ap_mode && !n.ssid.length()) return send_fail(request, 400, "choose a network");
    if (n.ssid.length() > 32) return send_fail(request, 400, "network name must be 1-32 bytes");
    if (n.wifi_password.length() && (n.wifi_password.length() < 8 || n.wifi_password.length() > 63))
        return send_fail(request, 400, "Wi-Fi password must be 8-63 characters (or empty for an open network)");
    if (n.ap_mode && (n.ap_ssid.length() < 1 || n.ap_ssid.length() > 32))
        return send_fail(request, 400, "access point name must be 1-32 bytes");
    if ((n.ap_mode || ap_password.length()) && (n.ap_password.length() < 8 || n.ap_password.length() > 63))
        return send_fail(request, 400, "access point password must be 8-63 characters");
    if (!s.has_admin && !admin.length()) return send_fail(request, 400, "an admin password is required");
    if (admin.length() && (admin.length() < config::kMinAdminPassword || admin.length() > 64))
        return send_fail(request, 400, "admin password must be 8-64 characters");
    if (!config::valid_hostname(n.hostname))
        return send_fail(request, 400, "hostname: 1-32 of a-z, 0-9 and '-', not starting or ending with '-'");
    if (port < 1 || port > 65535) return send_fail(request, 400, "port must be 1-65535");
    n.port = (uint16_t)port;

    config::save(n, admin);
    if (admin.length()) auth::logout_all();
    JsonDocument doc;
    doc["ok"] = true;
    doc["wifi_mode"] = n.ap_mode ? "ap" : "client";
    doc["hostname"] = n.hostname;
    doc["port"] = n.port;
    send_json(request, 200, doc);
    g_restart_at = millis() + 1500;
}

void handle_factory_reset(AsyncWebServerRequest* request) {
    if (!require_session(request)) return;
    config::erase();
    auth::logout_all();
    JsonDocument doc;
    doc["ok"] = true;
    send_json(request, 200, doc);
    g_restart_at = millis() + 1500;
}

void handle_info(AsyncWebServerRequest* request) {
    if (!require_session(request)) return;
    expansion::Stats s = expansion::stats();
    JsonDocument doc;
    doc["version"] = kVersion;
    ota::describe(doc["firmware"].to<JsonObject>());
    doc["uptime_ms"] = millis();
    doc["heap_free"] = ESP.getFreeHeap();
    doc["heap_min"] = ESP.getMinFreeHeap();
    doc["psram_free"] = ESP.getFreePsram();
    doc["temperature_c"] = recon::chip_temperature();
    doc["rssi"] = WiFi.RSSI();
    doc["client"] = g_active != 0;
    int viewers = 0;
    portENTER_CRITICAL(&g_mux);
    for (auto& p : g_peers) viewers += p.id && p.role == RoleViewer;
    portEXIT_CRITICAL(&g_mux);
    doc["viewers"] = viewers;
    JsonObject link = doc["link"].to<JsonObject>();
    link["flipper"] = expansion::flipper_up();
    link["rpc"] = expansion::rpc_up();
    link["baud"] = s.baud;
    link["requested_baud"] = s.requested_baud;
    link["handshakes"] = s.handshakes;
    link["handshake_failures"] = s.handshake_failures;
    link["link_drops"] = s.link_drops;
    link["frames_tx"] = s.frames_tx;
    link["frames_rx"] = s.frames_rx;
    link["rpc_bytes_tx"] = s.rpc_bytes_tx;
    link["rpc_bytes_rx"] = s.rpc_bytes_rx;
    link["checksum_errors"] = s.checksum_errors;
    link["ack_timeouts"] = s.ack_timeouts;
    link["rx_timeouts"] = s.rx_timeouts;
    link["nacks"] = s.nacks;
    link["dropped_events"] = s.dropped_events;
    link["tx_overflows"] = s.tx_overflows;
    link["last_error"] = s.last_error;
    send_json(request, 200, doc);
}

// Measurement aid: POST /api/baud?value=921600
void handle_baud(AsyncWebServerRequest* request) {
    if (!require_session(request)) return;
    if (!request->hasParam("value")) return send_fail(request, 400, "value missing");
    uint32_t baud = request->getParam("value")->value().toInt();
    if (baud < kMinBaud || baud > kMaxBaud) return send_fail(request, 400, "out of range");
    expansion::set_baud(baud);
    logf("baud change to %lu requested", (unsigned long)baud);
    JsonDocument doc;
    doc["ok"] = true;
    send_json(request, 200, doc);
}

// GET /api/led: what the board's LED shows. POST /api/led: mode=status | mode=color (r, g, b 0..255) |
// mode=neon (period ms, phase 0..1 of the cycle now); status_light=0|1 switches the status light (saved).
void handle_led(AsyncWebServerRequest* request) {
    if (!require_session(request)) return;
    if (request->method() == HTTP_POST) {
        auto num = [&](const char* k, long dflt) {
            return request->hasParam(k, true) ? request->getParam(k, true)->value().toInt() : dflt;
        };
        if (request->hasParam("status_light", true)) {
            bool on = num("status_light", 1) != 0;
            config::set_status_light(on);
            led::set_status_light(on);
        }
        String mode = request->hasParam("mode", true) ? request->getParam("mode", true)->value() : "";
        if (mode == "status") {
            led::automatic();
        } else if (mode == "color") {
            led::color(constrain(num("r", 0), 0, 255), constrain(num("g", 0), 0, 255), constrain(num("b", 0), 0, 255));
        } else if (mode == "neon") {
            float phase = request->hasParam("phase", true) ? request->getParam("phase", true)->value().toFloat() : 0;
            led::neon(num("period", 3000), phase);
        } else if (mode.length()) {
            return send_fail(request, 400, "mode: status, color or neon");
        }
    }
    JsonDocument doc;
    led::describe(doc.to<JsonObject>());
    doc["ok"] = true;
    send_json(request, 200, doc);
}

// What the status light shows now.
led::Status board_status() {
    static const bool crashed = [] {
        esp_reset_reason_t r = esp_reset_reason();
        return r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT ||
               r == ESP_RST_BROWNOUT;
    }();
    if (ota::uploading()) return led::Status::Update;
    if (crashed && millis() < 4000) return led::Status::Alert;
    if (g_setup_mode) return led::Status::Setup;
    if (recon::radio_busy()) return led::Status::JobOffline;
    if (recon::running()) return led::Status::Job;
    if (g_own_ap || WiFi.status() == WL_CONNECTED) return led::Status::Connected;
    return led::Status::Connecting;
}

void start_http(uint16_t port) {
    server = new AsyncWebServer(port);
    ws.onEvent(on_ws_event);
    server->addHandler(&ws);
    server->on("/api/state", HTTP_GET, handle_state);
    server->on("/api/login", HTTP_POST, handle_login);
    server->on("/api/logout", HTTP_POST, handle_logout);
    server->on("/api/scan", HTTP_GET, handle_scan);
    server->on("/api/setup", HTTP_POST, handle_setup);
    server->on("/api/factory-reset", HTTP_POST, handle_factory_reset);
    server->on("/api/info", HTTP_GET, handle_info);
    server->on("/api/baud", HTTP_POST, handle_baud);
    server->on("/api/led", HTTP_ANY, handle_led);
    ota::add_routes(server, session);
    recon::add_routes(server, session);
    // In setup mode the start page is the setup page, until an admin password exists: then the remote can be
    // used over the setup access point too (it asks for the login).
    server->rewrite("/", "/setup.html").setFilter([](AsyncWebServerRequest*) {
        return g_setup_mode && !config::get().has_admin;
    });
    server->serveStatic("/", LittleFS, "/").setDefaultFile("index.html").setCacheControl("no-cache");
    server->onNotFound([](AsyncWebServerRequest* r) {
        // Captive portal: phones probe some well-known URL after joining; send them to the setup page.
        if (g_setup_mode) return r->redirect("http://192.168.4.1/setup.html");
        r->send(404, "text/plain", "not found");
    });
    server->begin();
}

// ------------------------------------------------------------------------------------------ Wi-Fi ----

void on_wifi_events() {
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t) { logf("wifi: got %s", WiFi.localIP().toString().c_str()); },
                 ARDUINO_EVENT_WIFI_STA_GOT_IP);
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
            logf("wifi: disconnected, reason %u", info.wifi_sta_disconnected.reason);
        },
        ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t) { logf("setup: a device joined the access point"); },
                 ARDUINO_EVENT_WIFI_AP_STACONNECTED);
}

void begin_station() {
    const config::Settings& s = config::get();
    WiFi.begin(s.ssid.c_str(), s.wifi_password.length() ? s.wifi_password.c_str() : nullptr);
}

// Tries the saved network for a while. Returns true when connected.
bool connect_saved() {
    if (!config::complete() || config::get().ap_mode) return false;
    WiFi.mode(WIFI_STA);
    WiFi.setHostname(config::get().hostname.c_str());
    WiFi.setSleep(false);  // modem sleep adds 100+ ms latency to every packet
    WiFi.setAutoReconnect(true);
    begin_station();
    uint32_t start = millis();
    while (millis() - start < kConnectWaitMs) {
        if (WiFi.status() == WL_CONNECTED) return true;
        delay(100);
    }
    return false;
}

// Access point mode: the board's own network with the user's name and password, on 192.168.4.1.
void start_own_ap() {
    const config::Settings& s = config::get();
    g_own_ap = true;
    WiFi.mode(WIFI_AP_STA);  // the idle station interface lets the settings page scan for networks
    WiFi.setSleep(false);
    WiFi.softAPConfig(kApIp, kApIp, IPAddress(255, 255, 255, 0));
    WiFi.softAP(s.ap_ssid.c_str(), s.ap_password.c_str());
    WiFi.softAPsetHostname(s.hostname.c_str());
    logf("wifi: access point mode, %u-character name, http://192.168.4.1:%u/", (unsigned)s.ap_ssid.length(), s.port);
}

void start_setup_ap() {
    g_setup_mode = true;
    uint8_t mac[6];
    WiFi.macAddress(mac);
    char ssid[24];
    snprintf(ssid, sizeof(ssid), "FLIPPER-SETUP-%02X%02X", mac[4], mac[5]);
    g_ap_ssid = ssid;
    // 8 characters without look-alikes (no 0/O, 1/I), about 40 bits; new on every boot.
    static const char kAlphabet[] = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    g_ap_password = "";
    for (int i = 0; i < 8; i++) g_ap_password += kAlphabet[esp_random() % 32];

    WiFi.disconnect();
    WiFi.mode(WIFI_AP_STA);  // the station interface is needed for network scans
    WiFi.setSleep(false);
    WiFi.softAPConfig(kApIp, kApIp, IPAddress(255, 255, 255, 0));
    WiFi.softAP(g_ap_ssid.c_str(), g_ap_password.c_str());
    dns.start(53, "*", kApIp);
    logf("setup: access point %s, password %s", g_ap_ssid.c_str(), g_ap_password.c_str());
}

// Setup mode: retry the saved network while nobody uses the access point (the station's channel
// changes would disturb them). Once it works, reboot into normal mode.
void setup_mode_tick() {
    dns.processNextRequest();
    if (!config::complete()) return;
    static uint32_t last_try = 0, connected_since = 0;
    bool busy = WiFi.softAPgetStationNum() > 0;
    if (WiFi.status() == WL_CONNECTED) {
        if (busy) {
            connected_since = 0;
        } else if (!connected_since) {
            connected_since = millis();
        } else if (millis() - connected_since > 10000 && !g_restart_at) {
            logf("setup: saved network works again, restarting");
            g_restart_at = millis() + 100;
        }
        return;
    }
    connected_since = 0;
    if (busy) {
        WiFi.disconnect();  // stop retrying while someone sets the board up
        last_try = millis();
    } else if (millis() - last_try > kSetupRetryMs && WiFi.scanComplete() != WIFI_SCAN_RUNNING) {
        last_try = millis();
        begin_station();
    }
}

void normal_mode_tick() {
    static uint32_t last_ok = 0, last_report = 0;
    recon::tick();
    if (recon::radio_busy()) {  // a Wi-Fi tool has the radio; the offline timer starts again afterwards
        last_ok = millis();
        return;
    }
    if (g_own_ap) {
        if (millis() - last_report > 30000) {
            last_report = millis();
            logf("status: access point, %d devices, flipper %d rpc %d", WiFi.softAPgetStationNum(),
                 expansion::flipper_up(), expansion::rpc_up());
        }
        return;
    }
    if (WiFi.status() == WL_CONNECTED) {
        last_ok = millis();
        if (millis() - last_report > 30000) {
            last_report = millis();
            logf("status: ip %s rssi %d flipper %d rpc %d", WiFi.localIP().toString().c_str(), WiFi.RSSI(),
                 expansion::flipper_up(), expansion::rpc_up());
        }
    } else if (millis() - last_ok > kOfflineRebootMs && !g_restart_at) {
        logf("wifi: offline for %lu s, restarting", (unsigned long)(kOfflineRebootMs / 1000));
        g_restart_at = millis() + 100;  // the next boot opens the setup access point if it stays down
    }
}

// BOOT button: a short press shows the setup access point's details on the Flipper again (setup mode);
// holding it for 5 s erases all settings.
void boot_button_tick() {
    static uint32_t pressed_since = 0;
    if (digitalRead(kBootButton) == LOW) {
        if (!pressed_since) pressed_since = millis();
        if (millis() - pressed_since > kFactoryResetMs && !g_restart_at) {
            logf("BOOT held: factory reset");
            config::erase();
            auth::logout_all();
            g_restart_at = millis() + 100;
        }
    } else {
        bool short_press = pressed_since && millis() - pressed_since > 50 && millis() - pressed_since < 2000;
        if (short_press && !g_setup_mode) {
            logf("BOOT pressed: stopping the running Wi-Fi tool, if any");
            recon::stop_current();
        }
        if (short_press && g_setup_mode && !g_screen_shown) {
            g_screen_closed = false;
            g_screen_forced = true;
            logf("BOOT pressed: showing the setup screen again");
        }
        pressed_since = 0;
    }
}

// Wi-Fi tools that use the radio on other channels take the board off its network for a while.
void leave_network() {
    if (g_own_ap) {
        WiFi.enableAP(false);
    } else {
        WiFi.setAutoReconnect(false);
        WiFi.disconnect();
    }
}

void rejoin_network() {
    if (g_own_ap) {
        start_own_ap();
    } else {
        WiFi.setAutoReconnect(true);
        begin_station();
    }
}

}  // namespace

void setup() {
    log_begin();
    ota::begin(notify_logged_in, restart_in);
    pinMode(kBootButton, INPUT_PULLUP);
    expansion::begin(kUart, kTxPin, kRxPin, kBaud);
    config::begin();
    led::begin(config::get().status_light);
    auth::begin();
    if (!LittleFS.begin(false, "/littlefs", 10, "assets")) logf("assets: mount failed (run uploadfs)");

    WiFi.persistent(false);  // settings come from our own NVS namespace only
    on_wifi_events();
    const config::Settings& s = config::get();
    recon::begin({notify_logged_in, leave_network, rejoin_network, [] { return !ota::pending_verify(); },
                  config::complete() && s.ap_mode});
    if (config::complete() && s.ap_mode) {
        start_own_ap();
        if (MDNS.begin(s.hostname.c_str())) MDNS.addService("http", "tcp", s.port);
        start_http(s.port);
        logf("flipper-wifi-remote %s started in access point mode", kVersion);
    } else if (connect_saved()) {
        if (MDNS.begin(s.hostname.c_str())) MDNS.addService("http", "tcp", s.port);
        start_http(s.port);
        logf("flipper-wifi-remote %s started at http://%s.local:%u/", kVersion, s.hostname.c_str(), s.port);
    } else {
        logf(config::complete() ? "wifi: saved network not reachable, starting setup" : "not set up yet");
        start_setup_ap();
        if (MDNS.begin(s.hostname.c_str())) MDNS.addService("http", "tcp", 80);
        start_http(80);  // phones look for the captive portal on port 80
        logf("flipper-wifi-remote %s in setup mode", kVersion);
    }
}

void loop() {
    pump_events();
    show_setup_screen();
    if (g_setup_mode) setup_mode_tick();
    else normal_mode_tick();
    boot_button_tick();
    led::tick(board_status());
    ota::tick(server && !g_setup_mode && (g_own_ap || WiFi.status() == WL_CONNECTED));

    static uint32_t last_cleanup = 0;
    if (millis() - last_cleanup > 1000) {
        last_cleanup = millis();
        ws.cleanupClients(kMaxPeers + 1);  // safety net; peer_add() refuses extra clients first
        close_unauthenticated();
    }
    if (g_restart_at && (int32_t)(millis() - g_restart_at) >= 0) {
        delay(200);
        auth::keep_for_restart();  // logged-in clients stay logged in (after an update, for example)
        ESP.restart();
    }
    delay(1);
}
