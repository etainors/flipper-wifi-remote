// Debug log over the board's own USB port (USB CDC). Never blocks: when no computer is listening,
// messages are dropped. The UART to the Flipper must never carry log text.
#pragma once

void log_begin();
void logf(const char* fmt, ...) __attribute__((format(printf, 1, 2)));

#include <Arduino.h>

// The last log lines before the previous restart (kept in RTC memory, which survives a crash but not a
// power cycle), and why the chip restarted. Empty after power-on.
String log_previous();
const char* reset_reason_name();
