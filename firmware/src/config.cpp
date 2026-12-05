#include "config.h"

#include <Preferences.h>
#include <esp_random.h>
#include <mbedtls/md.h>
#include <mbedtls/pkcs5.h>

#include "log.h"

namespace config {
namespace {

constexpr const char* kNamespace = "fwr";
constexpr size_t kSaltSize = 16, kHashSize = 32;
constexpr unsigned kIterations = 2000;  // about 0.1 s on the ESP32-S2 with the SHA accelerator

Settings g_settings;

bool pbkdf2(const String& password, const uint8_t* salt, uint8_t* out) {
    mbedtls_md_context_t ctx;
    mbedtls_md_init(&ctx);
    bool ok = mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1) == 0 &&
              mbedtls_pkcs5_pbkdf2_hmac(&ctx, reinterpret_cast<const uint8_t*>(password.c_str()), password.length(),
                                        salt, kSaltSize, kIterations, kHashSize, out) == 0;
    mbedtls_md_free(&ctx);
    return ok;
}

void load() {
    Preferences p;
    p.begin(kNamespace, true);
    g_settings.ap_mode = p.getBool("apmode", false);
    g_settings.ssid = p.getString("ssid", "");
    g_settings.wifi_password = p.getString("wifipass", "");
    g_settings.ap_ssid = p.getString("apssid", "");
    g_settings.ap_password = p.getString("appass", "");
    g_settings.hostname = p.getString("host", kDefaultHostname);
    g_settings.port = p.getUShort("port", kDefaultPort);
    g_settings.recon = p.getBool("recon", false);
    g_settings.status_light = p.getBool("statusled", true);
    g_settings.has_admin = p.getBytesLength("adminhash") == kHashSize && p.getBytesLength("adminsalt") == kSaltSize;
    p.end();
    if (!valid_hostname(g_settings.hostname)) g_settings.hostname = kDefaultHostname;
    if (!g_settings.port) g_settings.port = kDefaultPort;
}

}  // namespace

void begin() { load(); }

const Settings& get() { return g_settings; }

bool complete() {
    if (!g_settings.has_admin) return false;
    if (g_settings.ap_mode) return g_settings.ap_ssid.length() && g_settings.ap_password.length() >= 8;
    return g_settings.ssid.length() > 0;
}

void save(const Settings& s, const String& admin_password) {
    Preferences p;
    p.begin(kNamespace, false);
    p.putBool("apmode", s.ap_mode);
    p.putString("ssid", s.ssid);
    p.putString("wifipass", s.wifi_password);
    p.putString("apssid", s.ap_ssid);
    p.putString("appass", s.ap_password);
    p.putString("host", s.hostname);
    p.putUShort("port", s.port);
    if (admin_password.length()) {
        uint8_t salt[kSaltSize], hash[kHashSize];
        esp_fill_random(salt, sizeof(salt));
        if (pbkdf2(admin_password, salt, hash)) {
            p.putBytes("adminsalt", salt, sizeof(salt));
            p.putBytes("adminhash", hash, sizeof(hash));
        } else {
            logf("config: hashing the admin password failed");
        }
    }
    p.end();
    load();
    logf("config: saved (%s mode, hostname %s, port %u)", g_settings.ap_mode ? "access point" : "client",
         g_settings.hostname.c_str(), g_settings.port);
}

void set_recon(bool on) {
    Preferences p;
    p.begin(kNamespace, false);
    p.putBool("recon", on);
    p.end();
    g_settings.recon = on;
    logf("config: Wi-Fi tools %s", on ? "on" : "off");
}

void set_status_light(bool on) {
    Preferences p;
    p.begin(kNamespace, false);
    p.putBool("statusled", on);
    p.end();
    g_settings.status_light = on;
    logf("config: status light %s", on ? "on" : "off");
}

bool check_admin(const String& password) {
    uint8_t salt[kSaltSize], stored[kHashSize], hash[kHashSize];
    Preferences p;
    p.begin(kNamespace, true);
    bool have = p.getBytes("adminsalt", salt, sizeof(salt)) == kSaltSize &&
                p.getBytes("adminhash", stored, sizeof(stored)) == kHashSize;
    p.end();
    if (!have || !pbkdf2(password, salt, hash)) return false;
    uint8_t diff = 0;
    for (size_t i = 0; i < kHashSize; i++) diff |= hash[i] ^ stored[i];
    return diff == 0;
}

void erase() {
    Preferences p;
    p.begin(kNamespace, false);
    p.clear();
    p.end();
    load();
    logf("config: erased");
}

bool valid_hostname(const String& name) {
    if (name.length() < 1 || name.length() > 32 || name[0] == '-' || name[name.length() - 1] == '-') return false;
    for (char c : name) {
        if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
    }
    return true;
}

}  // namespace config
