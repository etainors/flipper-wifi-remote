// Access point scan (stays on the network) and the sighting log.

#include <WiFi.h>
#include <esp_wifi.h>

#include "jobs.h"
#include "tools.h"

namespace recon {
namespace {

struct Sighting {
    uint32_t t_ms;  // board uptime
    uint8_t bssid[6];
    int8_t rssi;
    uint8_t channel;
    uint8_t auth;
    char ssid[33];
};

constexpr size_t kLogMax = 4000;
Sighting* g_log = nullptr;  // ring buffer in PSRAM
size_t g_log_head = 0, g_log_count = 0;
portMUX_TYPE g_log_mux = portMUX_INITIALIZER_UNLOCKED;

}  // namespace

const char* auth_name(uint8_t a) {
    switch (a) {
        case WIFI_AUTH_OPEN: return "open";
        case WIFI_AUTH_WEP: return "WEP";
        case WIFI_AUTH_WPA_PSK: return "WPA";
        case WIFI_AUTH_WPA2_PSK: return "WPA2";
        case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
        case WIFI_AUTH_WPA2_ENTERPRISE: return "WPA2-EAP";
        case WIFI_AUTH_WPA3_PSK: return "WPA3";
        case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3";
        case WIFI_AUTH_WAPI_PSK: return "WAPI";
        default: return "?";
    }
}

const char* cipher_name(uint8_t c) {
    switch (c) {
        case WIFI_CIPHER_TYPE_NONE: return "none";
        case WIFI_CIPHER_TYPE_WEP40: return "WEP40";
        case WIFI_CIPHER_TYPE_WEP104: return "WEP104";
        case WIFI_CIPHER_TYPE_TKIP: return "TKIP";
        case WIFI_CIPHER_TYPE_CCMP: return "CCMP";
        case WIFI_CIPHER_TYPE_TKIP_CCMP: return "TKIP/CCMP";
        default: return "?";
    }
}

String mac_str(const uint8_t* m) {
    char b[18];
    snprintf(b, sizeof(b), "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
    return String(b);
}

bool parse_mac(const char* s, uint8_t* out) {
    if (!s) return false;
    unsigned v[6];
    if (sscanf(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) != 6) return false;
    for (int i = 0; i < 6; i++) {
        if (v[i] > 255) return false;
        out[i] = (uint8_t)v[i];
    }
    return true;
}

void log_sighting(const uint8_t* bssid, const char* ssid, size_t ssid_len, int8_t rssi, uint8_t channel, uint8_t auth) {
    if (!g_log) {
        g_log = static_cast<Sighting*>(ps_malloc(sizeof(Sighting) * kLogMax));
        if (!g_log) return;
    }
    Sighting s;
    s.t_ms = millis();
    memcpy(s.bssid, bssid, 6);
    s.rssi = rssi;
    s.channel = channel;
    s.auth = auth;
    if (ssid_len > 32) ssid_len = 32;
    memcpy(s.ssid, ssid, ssid_len);
    s.ssid[ssid_len] = 0;
    portENTER_CRITICAL(&g_log_mux);
    g_log[(g_log_head + g_log_count) % kLogMax] = s;
    if (g_log_count < kLogMax) g_log_count++;
    else g_log_head = (g_log_head + 1) % kLogMax;
    portEXIT_CRITICAL(&g_log_mux);
}

size_t log_count() { return g_log_count; }

void log_clear() {
    portENTER_CRITICAL(&g_log_mux);
    g_log_head = g_log_count = 0;
    portEXIT_CRITICAL(&g_log_mux);
}

// One CSV line per sighting, oldest first; `i` counts from the oldest. False past the end.
bool log_line(size_t i, String& out) {
    Sighting s;
    portENTER_CRITICAL(&g_log_mux);
    bool ok = i < g_log_count;
    if (ok) s = g_log[(g_log_head + i) % kLogMax];
    portEXIT_CRITICAL(&g_log_mux);
    if (!ok) return false;
    String ssid;
    for (const char* p = s.ssid; *p; p++) {  // CSV: quote, double inner quotes, drop control characters
        if (*p == '"') ssid += "\"\"";
        else if ((uint8_t)*p >= 0x20) ssid += *p;
    }
    char head[64];
    snprintf(head, sizeof(head), "%lu,%s,", (unsigned long)s.t_ms, mac_str(s.bssid).c_str());
    out = head;
    out += '"';
    out += ssid;
    out += "\",";
    out += s.channel;
    out += ',';
    out += s.rssi;
    out += ',';
    out += auth_name(s.auth);
    out += '\n';
    return true;
}

// Fills `out` with one object per access point found. Returns the number, or -1 on failure.
int scan_aps(JsonArray out, bool passive, uint32_t ms_per_channel, uint8_t channel, const uint8_t* bssid, bool log) {
    int n = WiFi.scanNetworks(false, true, passive, ms_per_channel, channel, nullptr, bssid);
    if (n < 0) return -1;
    for (int i = 0; i < n; i++) {
        auto* r = static_cast<wifi_ap_record_t*>(WiFi.getScanInfoByIndex(i));
        if (!r) continue;
        size_t len = strnlen(reinterpret_cast<const char*>(r->ssid), 32);
        if (log) log_sighting(r->bssid, reinterpret_cast<const char*>(r->ssid), len, r->rssi, r->primary, r->authmode);
        JsonObject o = out.add<JsonObject>();
        o["bssid"] = mac_str(r->bssid);
        o["ssid"] = String(reinterpret_cast<const char*>(r->ssid)).substring(0, len);
        o["ch"] = r->primary;
        if (r->second == WIFI_SECOND_CHAN_ABOVE) o["ch2"] = "+";
        else if (r->second == WIFI_SECOND_CHAN_BELOW) o["ch2"] = "-";
        o["rssi"] = r->rssi;
        o["auth"] = auth_name(r->authmode);
        o["cipher"] = cipher_name(r->pairwise_cipher);
        String phy;
        if (r->phy_11b) phy += 'b';
        if (r->phy_11g) phy += 'g';
        if (r->phy_11n) phy += 'n';
        if (r->phy_lr) phy += "LR";
        o["phy"] = phy;
        if (r->wps) o["wps"] = true;
        if (r->ftm_responder) o["ftm"] = true;
        if (r->country.cc[0] >= 'A') o["country"] = String(r->country.cc[0]) + r->country.cc[1];
    }
    WiFi.scanDelete();
    return n;
}

// ---- job: scan ----
// params: passive (bool), dwell (ms per channel, 50..1500), channel (0 = all)

int scan_leaves(const JsonDocument&, String&) { return 0; }

void scan_run(Ctx& ctx) {
    bool passive = ctx.params["passive"] | false;
    int dwell = param_int(ctx.params, "dwell", passive ? 300 : 120, 50, 1500);
    int channel = param_int(ctx.params, "channel", 0, 0, 14);
    JsonArray aps = ctx.result["aps"].to<JsonArray>();
    ctx.progress = 10;
    int n = scan_aps(aps, passive, dwell, channel, nullptr, true);
    if (n < 0) {
        ctx.error = "scan failed (another scan running?)";
        return;
    }
    ctx.result["passive"] = passive;
    ctx.result["dwell"] = dwell;
    ctx.result["home_channel"] = home_channel();
    ctx.result["uptime_ms"] = millis();
}

}  // namespace recon
