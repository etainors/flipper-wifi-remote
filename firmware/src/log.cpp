#include "log.h"

#include <Arduino.h>
#include <esp_log.h>
#include <stdarg.h>

namespace {

void write_line(const char* text, size_t len) {
    if (!Serial) return;  // no host listening
    // The CDC buffer is small; write in pieces that fit and drop the rest instead of blocking.
    while (len) {
        int room = Serial.availableForWrite();
        if (room <= 0) return;
        size_t n = len < (size_t)room ? len : (size_t)room;
        Serial.write(reinterpret_cast<const uint8_t*>(text), n);
        text += n;
        len -= n;
    }
}

// ESP-IDF components log through vprintf to the console UART, which is the UART wired to the Flipper.
// Route those messages to USB instead.
int idf_vprintf(const char* fmt, va_list args) {
    char buf[200];
    int n = vsnprintf(buf, sizeof(buf), fmt, args);
    if (n > 0) write_line(buf, n < (int)sizeof(buf) ? n : sizeof(buf) - 1);
    return n;
}

}  // namespace

void log_begin() {
    Serial.setTxTimeoutMs(0);
    Serial.begin(115200);
    esp_log_set_vprintf(idf_vprintf);
    esp_log_level_set("*", ESP_LOG_WARN);
}

void logf(const char* fmt, ...) {
    char buf[200];
    unsigned long ms = millis();
    int n = snprintf(buf, sizeof(buf), "%lu.%03lu ", ms / 1000, ms % 1000);
    va_list args;
    va_start(args, fmt);
    n += vsnprintf(buf + n, sizeof(buf) - n - 2, fmt, args);
    va_end(args);
    if (n > (int)sizeof(buf) - 3) n = sizeof(buf) - 3;
    buf[n++] = '\r';
    buf[n++] = '\n';
    write_line(buf, n);
}
