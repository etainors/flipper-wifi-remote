// Persistent settings in NVS (namespace "fwr"): Wi-Fi mode (join a network, or open the board's own access
// point), both sets of credentials, admin password hash, hostname, HTTP port, Wi-Fi tools and status light
// switches.
// Nothing is compiled in; a freshly flashed board has no settings and starts the setup access point.
#pragma once

#include <Arduino.h>

namespace config {

constexpr uint16_t kDefaultPort = 80;
constexpr const char* kDefaultHostname = "flipper";
constexpr size_t kMinAdminPassword = 8;

struct Settings {
    bool ap_mode;          // true: the board opens its own access point instead of joining a network
    String ssid;           // client mode network; empty: no network saved
    String wifi_password;  // empty: open network
    String ap_ssid;        // access point mode: network name
    String ap_password;    // access point mode: WPA2 password, 8..63 characters
    String hostname;       // mDNS name, [a-z0-9-], 1..32 characters
    uint16_t port;         // HTTP port
    bool has_admin;        // an admin password is set
    bool recon;            // Wi-Fi tools (recon.h) are switched on; off by default
    bool status_light;     // the board's LED shows its state (led.h); on by default
};

void begin();
const Settings& get();

// Everything that is needed to leave setup mode: an admin password and, for the chosen mode, a network
// (client) or an access point name and password.
bool complete();

// Saves everything in `s` except has_admin. An empty admin password keeps the current one.
void save(const Settings& s, const String& admin_password);

// Constant-time check against the stored PBKDF2 hash. False when no password is set.
bool check_admin(const String& password);

// Switches the Wi-Fi tools on or off (saved at once, no restart).
void set_recon(bool on);

// Switches the board's status light on or off (saved at once).
void set_status_light(bool on);

// Erases all settings (factory reset).
void erase();

bool valid_hostname(const String& name);

}  // namespace config
