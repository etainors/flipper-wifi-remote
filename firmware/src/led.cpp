#include "led.h"

#include <Arduino.h>

namespace led {
namespace {

constexpr int kPins[3] = {6, 5, 4};  // red, green, blue
constexpr int kFirstChannel = 0;     // LEDC channels 0..2
constexpr uint32_t kMaxDuty = 20;    // of 255: full brightness is far too bright

// Same colors and order as the web app's neon (web/js/neon.js): neighbours differ in one channel.
constexpr uint8_t kNeon[6][3] = {{255, 0, 0}, {255, 0, 255}, {0, 0, 255}, {0, 255, 255}, {0, 255, 0}, {255, 255, 0}};

enum class Mode : uint8_t { Status, Color, Neon };

Mode g_mode = Mode::Status;
bool g_status_light = true;
uint8_t g_color[3] = {0, 0, 0};
uint32_t g_period = 3000, g_neon_origin = 0;
Status g_status = Status::Connecting;
uint32_t g_status_since = 0;
int g_shown[3] = {-1, -1, -1};

const char* status_name(Status s) {
    switch (s) {
        case Status::Connecting: return "connecting";
        case Status::Connected: return "connected";
        case Status::Setup: return "setup";
        case Status::Job: return "tool";
        case Status::JobOffline: return "tool-offline";
        case Status::Update: return "update";
        case Status::Alert: return "alert";
    }
    return "?";
}

void write(uint8_t r, uint8_t g, uint8_t b) {
    const uint8_t v[3] = {r, g, b};
    for (int i = 0; i < 3; i++) {
        if (g_shown[i] == v[i]) continue;
        g_shown[i] = v[i];
        ledcWrite(kFirstChannel + i, 255 - (uint32_t)v[i] * kMaxDuty / 255);  // low: lit
    }
}

bool blink(uint32_t on_ms, uint32_t off_ms) { return (millis() - g_status_since) % (on_ms + off_ms) < on_ms; }

void render_status() {
    if (!g_status_light) return write(0, 0, 0);
    switch (g_status) {
        case Status::Connecting: return blink(250, 750) ? write(0, 0, 255) : write(0, 0, 0);
        case Status::Connected: return millis() - g_status_since < 3000 ? write(0, 255, 0) : write(0, 0, 0);
        case Status::Setup: return blink(1000, 1000) ? write(255, 255, 0) : write(0, 0, 0);
        case Status::Job: return write(0, 0, 255);
        case Status::JobOffline: return write(255, 0, 255);
        case Status::Update: return blink(150, 150) ? write(0, 255, 255) : write(0, 0, 0);
        case Status::Alert: return blink(200, 200) ? write(255, 0, 0) : write(0, 0, 0);
    }
}

void render_neon() {
    uint32_t t = (millis() - g_neon_origin) % g_period;
    uint32_t pos = t * 6 * 256 / g_period;  // 1/256 steps through the six colors
    const uint8_t* a = kNeon[pos / 256];
    const uint8_t* b = kNeon[(pos / 256 + 1) % 6];
    uint32_t f = pos % 256;
    uint8_t c[3];
    for (int i = 0; i < 3; i++) c[i] = (uint8_t)(a[i] + ((int)b[i] - a[i]) * (int)f / 256);
    write(c[0], c[1], c[2]);
}

}  // namespace

void begin(bool status_light) {
    g_status_light = status_light;
    for (int i = 0; i < 3; i++) {
        ledcSetup(kFirstChannel + i, 5000, 8);
        ledcAttachPin(kPins[i], kFirstChannel + i);
    }
    write(0, 0, 0);
}

void tick(Status now) {
    if (now != g_status) {
        g_status = now;
        g_status_since = millis();
    }
    switch (g_mode) {
        case Mode::Status: render_status(); break;
        case Mode::Color: write(g_color[0], g_color[1], g_color[2]); break;
        case Mode::Neon: render_neon(); break;
    }
}

void set_status_light(bool on) { g_status_light = on; }

void color(uint8_t r, uint8_t g, uint8_t b) {
    g_color[0] = r, g_color[1] = g, g_color[2] = b;
    g_mode = Mode::Color;
}

void neon(uint32_t period_ms, float phase) {
    g_period = constrain(period_ms, 500UL, 60000UL);
    if (phase < 0 || phase >= 1) phase = 0;
    g_neon_origin = millis() - (uint32_t)(phase * g_period);
    g_mode = Mode::Neon;
}

void automatic() { g_mode = Mode::Status; }

void describe(JsonObject out) {
    out["mode"] = g_mode == Mode::Status ? "status" : g_mode == Mode::Color ? "color" : "neon";
    out["status_light"] = g_status_light;
    out["status"] = status_name(g_status);
    JsonArray c = out["color"].to<JsonArray>();
    for (int i = 0; i < 3; i++) c.add(g_shown[i] < 0 ? 0 : g_shown[i]);
    if (g_mode == Mode::Neon) out["period_ms"] = g_period;
}

}  // namespace led
