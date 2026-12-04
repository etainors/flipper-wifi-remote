// flipper-wifi-remote firmware for the Flipper Zero Wi-Fi Dev Board (ESP32-S2).
//
// Serves the web app from the "assets" partition and forwards raw RPC bytes between one browser
// (WebSocket /ws) and the Flipper, which it reaches through the Expansion Module protocol on the GPIO
// header. The JSON control channel is the same as the desktop bridge's (docs/PROTOCOL.md section 2).

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <LittleFS.h>
#include <WiFi.h>

#include "expansion.h"
#include "log.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy include/secrets.example.h to include/secrets.h and fill in your Wi-Fi network."
#endif

#ifndef DEVICE_HOSTNAME
#define DEVICE_HOSTNAME "flipper"
#endif

namespace {

constexpr const char* kVersion = "0.1.0";
constexpr const char* kProtobuf = "0.25";
constexpr uint16_t kHttpPort = 80;

// UART0 of the ESP32-S2 is wired to the Flipper's USART (GPIO header pins 13 TX / 14 RX).
constexpr int kUart = 0;
constexpr int kTxPin = 43;  // to the Flipper's RX (pin 14)
constexpr int kRxPin = 44;  // from the Flipper's TX (pin 13)
constexpr uint32_t kBaud = 230400;
constexpr uint32_t kMinBaud = 9600, kMaxBaud = 4000000;  // range the Flipper accepts

AsyncWebServer server(kHttpPort);
AsyncWebSocket ws("/ws");
volatile uint32_t g_active = 0;  // id of the controlling WebSocket client, 0 = none

String status_json(bool flipper, bool rpc, const char* reason) {
    JsonDocument doc;
    doc["type"] = "status";
    doc["flipper"] = flipper;
    doc["rpc"] = rpc;
    if (reason && *reason) doc["reason"] = reason;
    String out;
    serializeJson(doc, out);
    return out;
}

String hello_json() {
    JsonDocument doc;
    doc["type"] = "hello";
    doc["backend"] = "wifi-board";
    doc["version"] = kVersion;
    doc["protobuf"] = kProtobuf;
    JsonObject caps = doc["caps"].to<JsonObject>();
    caps["cli"] = "helper";
    caps["auth"] = "none";
    caps["ota"] = false;
    String out;
    serializeJson(doc, out);
    return out;
}

void send_error(AsyncWebSocketClient* client, JsonVariantConst id, const char* error) {
    JsonDocument doc;
    doc["type"] = "error";
    if (!id.isNull()) doc["id"] = id;
    doc["error"] = error;
    String out;
    serializeJson(doc, out);
    client->text(out);
}

void handle_text(AsyncWebSocketClient* client, const char* data, size_t len) {
    JsonDocument msg;
    if (deserializeJson(msg, data, len)) {
        send_error(client, JsonVariantConst(), "bad json");
        return;
    }
    const char* type = msg["type"] | "";
    JsonVariantConst id = msg["id"];
    if (!strcmp(type, "cli")) {
        send_error(client, id, "native cli disabled");  // the web app uses the helper FAP instead
    } else if (!id.isNull()) {
        send_error(client, id, "unknown type");
    }
}

void on_ws_event(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType type, void* arg,
                 uint8_t* data, size_t len) {
    switch (type) {
        case WS_EVT_CONNECT: {
            client->setCloseClientOnQueueFull(false);
            client->text(hello_json());
            uint32_t old = g_active;
            g_active = client->id();
            logf("ws: client %lu connected from %s", (unsigned long)client->id(),
                 client->remoteIP().toString().c_str());
            if (old) {
                ws.text(old, status_json(true, false, "taken over"));
                ws.close(old);
                logf("ws: client %lu taken over", (unsigned long)old);
                expansion::restart_rpc("reset");  // statuses go to the new client
            } else {
                client->text(status_json(expansion::flipper_up(), expansion::rpc_up(), "hello"));
            }
            break;
        }
        case WS_EVT_DISCONNECT:
            if (g_active == client->id()) {
                g_active = 0;
                logf("ws: client %lu disconnected", (unsigned long)client->id());
                expansion::restart_rpc("client left");
            }
            break;
        case WS_EVT_DATA: {
            auto* info = static_cast<AwsFrameInfo*>(arg);
            if (info->message_opcode == WS_BINARY) {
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

// Moves events from the Flipper link to the controlling client. Leaves them queued while the client's
// send queue is full, so a slow browser slows the link instead of losing RPC messages.
void pump_events() {
    for (int i = 0; i < 64; i++) {
        uint32_t id = g_active;
        AsyncWebSocketClient* client = id ? ws.client(id) : nullptr;
        if (client && client->queueIsFull()) return;
        expansion::EventType type;
        size_t size;
        const uint8_t* ev = expansion::next_event(&type, &size);
        if (!ev) return;
        if (client) {
            if (type == expansion::EventRpc) {
                client->binary(ev, size);
            } else if (size >= 1) {
                String reason(reinterpret_cast<const char*>(ev + 1), size - 1);
                client->text(status_json(ev[0] & 1, ev[0] & 2, reason.c_str()));
            }
        }
        expansion::release(ev);
    }
}

void handle_info(AsyncWebServerRequest* request) {
    expansion::Stats s = expansion::stats();
    JsonDocument doc;
    doc["version"] = kVersion;
    doc["uptime_ms"] = millis();
    doc["heap_free"] = ESP.getFreeHeap();
    doc["heap_min"] = ESP.getMinFreeHeap();
    doc["psram_free"] = ESP.getFreePsram();
    doc["rssi"] = WiFi.RSSI();
    doc["client"] = g_active != 0;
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
    String out;
    serializeJson(doc, out);
    request->send(200, "application/json", out);
}

// Development aid for measurements (no auth before Phase 4): POST /api/baud?value=921600
void handle_baud(AsyncWebServerRequest* request) {
    if (!request->hasParam("value")) return request->send(400, "text/plain", "value missing");
    uint32_t baud = request->getParam("value")->value().toInt();
    if (baud < kMinBaud || baud > kMaxBaud) return request->send(400, "text/plain", "out of range");
    expansion::set_baud(baud);
    logf("baud change to %lu requested", (unsigned long)baud);
    request->send(200, "text/plain", "ok");
}

// The ESP32-S2 only has 2.4 GHz. Log whether the configured network is visible (not its name).
void report_scan() {
    WiFi.disconnect();  // a scan fails while the station keeps retrying
    delay(100);
    int found = WiFi.scanNetworks();
    bool seen = false;
    for (int i = 0; i < found; i++) {
        if (WiFi.SSID(i) == WIFI_SSID) {
            logf("wifi: network seen on channel %ld, rssi %d, auth %d", (long)WiFi.channel(i), WiFi.RSSI(i),
                 (int)WiFi.encryptionType(i));
            seen = true;
        }
    }
    if (!seen) {
        logf("wifi: configured network (%u chars) not among %d visible networks (2.4 GHz only)",
             (unsigned)strlen(WIFI_SSID), found);
    }
    WiFi.scanDelete();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void start_wifi() {
    WiFi.mode(WIFI_STA);
    WiFi.setHostname(DEVICE_HOSTNAME);
    WiFi.setSleep(false);  // modem sleep adds 100+ ms latency to every packet
    WiFi.setAutoReconnect(true);
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t) { logf("wifi: got %s", WiFi.localIP().toString().c_str()); },
                 ARDUINO_EVENT_WIFI_STA_GOT_IP);
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
            logf("wifi: disconnected, reason %u", info.wifi_sta_disconnected.reason);
        },
        ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

}  // namespace

void setup() {
    log_begin();
    expansion::begin(kUart, kTxPin, kRxPin, kBaud);

    if (!LittleFS.begin(false, "/littlefs", 10, "assets")) logf("assets: mount failed (run uploadfs)");
    start_wifi();
    if (MDNS.begin(DEVICE_HOSTNAME)) MDNS.addService("http", "tcp", kHttpPort);

    ws.onEvent(on_ws_event);
    server.addHandler(&ws);
    server.on("/api/info", HTTP_GET, handle_info);
    server.on("/api/baud", HTTP_POST, handle_baud);
    server.serveStatic("/", LittleFS, "/").setDefaultFile("index.html").setCacheControl("no-cache");
    server.onNotFound([](AsyncWebServerRequest* r) { r->send(404, "text/plain", "not found"); });
    server.begin();
    logf("flipper-wifi-remote %s started", kVersion);
}

void loop() {
    pump_events();
    static uint32_t last_cleanup = 0;
    if (millis() - last_cleanup > 1000) {
        last_cleanup = millis();
        ws.cleanupClients(2);
    }
    static uint32_t last_report = 0;
    if (WiFi.status() == WL_CONNECTED && millis() - last_report > 30000) {
        last_report = millis();
        logf("status: ip %s rssi %d flipper %d rpc %d", WiFi.localIP().toString().c_str(), WiFi.RSSI(),
             expansion::flipper_up(), expansion::rpc_up());
    }
    static uint32_t last_scan = 0;
    if (WiFi.status() != WL_CONNECTED && millis() - last_scan > 20000) {
        last_scan = millis();
        report_scan();
    }
    delay(1);
}
