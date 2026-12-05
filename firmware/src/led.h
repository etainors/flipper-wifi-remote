#pragma once

#include <ArduinoJson.h>
#include <stdint.h>

// The Wi-Fi board's RGB LED: red GPIO6, green GPIO5, blue GPIO4, lit when the pin is low (same wiring as
// Flipper's own firmware for this board). Full brightness is capped to a low duty cycle.
//
// By default it is a status light (docs/ARCHITECTURE.md section 12). The web page can also set a color or a
// neon cycle; the status light comes back with automatic() or a restart.
namespace led {

enum class Status : uint8_t {
    Connecting,  // blue blink: joining the saved network
    Connected,   // green for 3 s after connecting, then dark
    Setup,       // yellow slow blink: setup access point
    Job,         // blue: a Wi-Fi tool runs, the board stays connected
    JobOffline,  // magenta: a Wi-Fi tool has taken the board off its network
    Update,      // cyan fast blink: a firmware or web app upload
    Alert,       // red blink after a crash or a rollback (first seconds after start)
};

void begin(bool status_light);
void tick(Status now);  // from loop(): renders the current mode

void set_status_light(bool on);  // the switch (saved by the caller)
void color(uint8_t r, uint8_t g, uint8_t b);
void neon(uint32_t period_ms, float phase);  // phase: 0..1 of the cycle at this moment
void automatic();                            // back to the status light
void describe(JsonObject out);

}  // namespace led
