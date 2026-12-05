#pragma once

// Updates over Wi-Fi (docs/ARCHITECTURE.md section 6, docs/PROTOCOL.md section 2.4):
//   POST /api/ota/firmware  raw application image -> written to the inactive A/B slot (web_a / web_b),
//                           verified, then the boot partition is switched and the board restarts.
//   POST /api/ota/assets    LittleFS image of the whole "assets" partition -> replaces the web app files,
//                           no restart.
//   GET  /api/ota           running slot, the other slot's firmware, rollback state.
// All three need the login token. Progress goes to every logged-in WebSocket as {"type":"ota",...}.
//
// Rollback: a new image boots in the "pending verify" state. tick() marks it valid once the board has
// been healthy (Wi-Fi up, HTTP serving) for a while; if that does not happen in time it restarts, and the
// bootloader then goes back to the previous slot.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ESPAsyncWebServer.h>

namespace ota {

using SessionFn = int (*)(AsyncWebServerRequest*);  // token slot or -1
using NotifyFn = void (*)(const String& json);      // send to every logged-in WebSocket
using RestartFn = void (*)(uint32_t delay_ms);

void begin(NotifyFn notify, RestartFn restart);
void add_routes(AsyncWebServer* server, SessionFn session);

// Call from loop(). healthy: Wi-Fi is up and the HTTP server is running in normal mode.
void tick(bool healthy);

bool uploading();                  // an upload is being received
bool pending_verify();             // running image still has to confirm itself
const char* running_slot();        // "web_a", "web_b", ...
void describe(JsonObject out);     // same fields as GET /api/ota

}  // namespace ota
