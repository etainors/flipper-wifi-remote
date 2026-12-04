// Shows the setup access point's name and password on the Flipper's own screen, so that only someone
// holding the Flipper can join it. Uses the RPC virtual display (PB.Main gui_start_virtual_display_request);
// the Flipper drops it when the RPC session ends. It covers the whole screen and takes the keys, so the
// firmware closes it on any key press, when a phone joins the access point, or after a few minutes.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace setup_screen {

// Builds the length-prefixed RPC message into `out` (at least kMessageSize bytes). Text is drawn in
// upper case; only A-Z, 0-9, space and "-.:/" have glyphs.
constexpr size_t kMessageSize = 1040;
size_t build(uint8_t* out, const char* ssid, const char* password, const char* url);

// True if `msg` (one length-prefixed RPC message from the Flipper) is a key event from the virtual display.
bool is_input_event(const uint8_t* msg, size_t size);

}  // namespace setup_screen
