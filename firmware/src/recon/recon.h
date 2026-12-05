#pragma once

// Wi-Fi tools: reconnaissance and diagnostics run by the board on request of a logged-in browser
// (docs/ARCHITECTURE.md section 10, docs/PROTOCOL.md section 2.5). Off until switched on in the settings.
//
// Work is done as jobs, one at a time, in a task of their own. Most jobs keep the board on its network.
// Jobs that need the radio on other channels (monitor mode with channel hopping) first leave the network:
// the browser loses the board for the job's duration, then the board rejoins by itself and keeps the result
// until it is fetched. Nothing here transmits crafted frames; there are no attack features.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ESPAsyncWebServer.h>

namespace recon {

using SessionFn = int (*)(AsyncWebServerRequest*);  // token slot or -1
using NotifyFn = void (*)(const String& json);      // send to every logged-in WebSocket

struct Hooks {
    NotifyFn notify;
    void (*leave_network)();   // drop the station connection / stop the board's access point
    void (*rejoin_network)();  // undo leave_network(); returns at once, joining happens in the background
    bool (*may_leave)();       // false while leaving would hurt (e.g. a new firmware still has to confirm itself)
    bool own_ap;               // the board runs its own access point instead of joining a network
};

void begin(const Hooks& hooks);
void add_routes(AsyncWebServer* server, SessionFn session);
void tick();          // from loop()
bool enabled();
bool running();       // a job is running
bool radio_busy();    // a job has taken the radio off the network: do not treat this as being offline
void stop_current();  // e.g. the BOOT button

// Board facts shared with /api/info.
float chip_temperature();

}  // namespace recon
