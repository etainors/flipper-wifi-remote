#pragma once

// The individual Wi-Fi tools and helpers they share. Registered in jobs.cpp.

#include <Arduino.h>
#include <ArduinoJson.h>

#include "jobs.h"

namespace recon {

// Shared helpers (scan.cpp)
const char* auth_name(uint8_t authmode);
const char* cipher_name(uint8_t cipher);
String mac_str(const uint8_t* mac);
bool parse_mac(const char* text, uint8_t* out);
int scan_aps(JsonArray out, bool passive, uint32_t ms_per_channel, uint8_t channel, const uint8_t* bssid, bool log);

// Sighting log (scan.cpp): every access point seen by a scan or in monitor mode, with the board's uptime.
void log_sighting(const uint8_t* bssid, const char* ssid, size_t ssid_len, int8_t rssi, uint8_t channel, uint8_t auth);
size_t log_count();
void log_clear();
bool log_line(size_t index, String& out);

// Jobs: <name>_leaves() and <name>_run() as in jobs.h.
int scan_leaves(const JsonDocument& p, String& why);
void scan_run(Ctx& ctx);
int ping_leaves(const JsonDocument& p, String& why);
void ping_run(Ctx& ctx);
int arp_leaves(const JsonDocument& p, String& why);
void arp_run(Ctx& ctx);
int ports_leaves(const JsonDocument& p, String& why);
void ports_run(Ctx& ctx);
int names_leaves(const JsonDocument& p, String& why);
void names_run(Ctx& ctx);
int dns_leaves(const JsonDocument& p, String& why);
void dns_run(Ctx& ctx);
int trace_leaves(const JsonDocument& p, String& why);
void trace_run(Ctx& ctx);
int check_leaves(const JsonDocument& p, String& why);
void check_run(Ctx& ctx);
int monitor_leaves(const JsonDocument& p, String& why);
void monitor_run(Ctx& ctx);
int fox_leaves(const JsonDocument& p, String& why);
void fox_run(Ctx& ctx);
int csi_leaves(const JsonDocument& p, String& why);
void csi_run(Ctx& ctx);
int ftm_leaves(const JsonDocument& p, String& why);
void ftm_run(Ctx& ctx);
int mac_leaves(const JsonDocument& p, String& why);
void mac_run(Ctx& ctx);
void mac_info(JsonObject out);  // current and factory MAC of the board's own interface

// Diagnostics outside jobs (diag.cpp)
void rssi_tick(bool radio_busy);         // 1 Hz sample of the board's own connection
void rssi_history(JsonDocument& out);    // {interval_ms, uptime_ms, samples: [dBm|null, oldest first]}
bool wol_send(const char* mac, String& why);

}  // namespace recon
