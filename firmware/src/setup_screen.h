// Shows the setup access point's name and password on the Flipper's own screen, so that only someone
// holding the Flipper can join it. Uses the RPC virtual display (PB.Main gui_start_virtual_display_request);
// the Flipper drops it when the RPC session ends, e.g. when a browser takes control.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace setup_screen {

// Builds the length-prefixed RPC message into `out` (at least kMessageSize bytes). Text is drawn in
// upper case; only A-Z, 0-9, space and "-.:/" have glyphs.
constexpr size_t kMessageSize = 1038;
size_t build(uint8_t* out, const char* ssid, const char* password, const char* url);

}  // namespace setup_screen
