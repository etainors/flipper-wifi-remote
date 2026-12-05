#include "log.h"

#include <Arduino.h>
#include <esp_log.h>
#include <stdarg.h>

namespace {

// Ring of recent log text in RTC memory; read once at boot as "the log before the restart".
constexpr uint32_t kRtcMagic = 0x464C4F47;
constexpr size_t kRtcSize = 2048;
struct RtcLog {
    uint32_t magic;
    uint32_t head;  // total bytes ever written
    char buf[kRtcSize];
};
RTC_NOINIT_ATTR RtcLog g_rtc;
String g_previous;

void rtc_write(const char* text, size_t len) {
    if (g_rtc.magic != kRtcMagic) return;
    for (size_t i = 0; i < len; i++) g_rtc.buf[g_rtc.head++ % kRtcSize] = text[i];
}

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
    esp_reset_reason_t why = esp_reset_reason();
    if (g_rtc.magic == kRtcMagic && why != ESP_RST_POWERON && why != ESP_RST_BROWNOUT) {
        uint32_t n = g_rtc.head < kRtcSize ? g_rtc.head : kRtcSize;
        for (uint32_t i = g_rtc.head - n; i < g_rtc.head; i++) {
            char c = g_rtc.buf[i % kRtcSize];
            if (c == '\n' || (c >= 0x20 && c < 0x7F)) g_previous += c;
        }
    }
    g_rtc.magic = kRtcMagic;
    g_rtc.head = 0;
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
    rtc_write(buf, n - 2);
    rtc_write("\n", 1);
    write_line(buf, n);
}

String log_previous() { return g_previous; }

const char* reset_reason_name() {
    switch (esp_reset_reason()) {
        case ESP_RST_POWERON: return "power-on";
        case ESP_RST_SW: return "software restart";
        case ESP_RST_PANIC: return "crash (panic)";
        case ESP_RST_INT_WDT: return "interrupt watchdog";
        case ESP_RST_TASK_WDT: return "task watchdog";
        case ESP_RST_WDT: return "watchdog";
        case ESP_RST_BROWNOUT: return "brownout";
        case ESP_RST_DEEPSLEEP: return "deep sleep";
        default: return "other";
    }
}
