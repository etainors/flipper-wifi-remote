// Debug log over the board's own USB port (USB CDC). Never blocks: when no computer is listening,
// messages are dropped. The UART to the Flipper must never carry log text.
#pragma once

void log_begin();
void logf(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
