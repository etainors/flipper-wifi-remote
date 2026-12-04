// Persistent settings in NVS (namespace "fwr"): Wi-Fi network, admin password hash, hostname, HTTP port.
// Nothing is compiled in; a freshly flashed board has no settings and starts the setup access point.
#pragma once

#include <Arduino.h>

namespace config {

constexpr uint16_t kDefaultPort = 80;
constexpr const char* kDefaultHostname = "flipper";
constexpr size_t kMinAdminPassword = 8;

struct Settings {
    String ssid;           // empty: no network saved
    String wifi_password;  // empty: open network
    String hostname;       // mDNS name, [a-z0-9-], 1..32 characters
    uint16_t port;         // HTTP port
    bool has_admin;        // an admin password is set
};

void begin();
const Settings& get();

// Everything that is needed to leave setup mode: a network and an admin password.
bool complete();

// Saves the given fields. An empty admin password keeps the current one.
void save(const String& ssid, const String& wifi_password, const String& admin_password, const String& hostname,
          uint16_t port);

// Constant-time check against the stored PBKDF2 hash. False when no password is set.
bool check_admin(const String& password);

// Erases all settings (factory reset).
void erase();

bool valid_hostname(const String& name);

}  // namespace config
