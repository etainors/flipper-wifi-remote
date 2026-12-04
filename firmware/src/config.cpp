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
    g_settings.ssid = p.getString("ssid", "");
    g_settings.wifi_password = p.getString("wifipass", "");
    g_settings.hostname = p.getString("host", kDefaultHostname);
    g_settings.port = p.getUShort("port", kDefaultPort);
    g_settings.has_admin = p.getBytesLength("adminhash") == kHashSize && p.getBytesLength("adminsalt") == kSaltSize;
    p.end();
    if (!valid_hostname(g_settings.hostname)) g_settings.hostname = kDefaultHostname;
    if (!g_settings.port) g_settings.port = kDefaultPort;
}

}  // namespace

void begin() { load(); }

const Settings& get() { return g_settings; }

bool complete() { return g_settings.ssid.length() && g_settings.has_admin; }

void save(const String& ssid, const String& wifi_password, const String& admin_password, const String& hostname,
          uint16_t port) {
    Preferences p;
    p.begin(kNamespace, false);
    p.putString("ssid", ssid);
    p.putString("wifipass", wifi_password);
    p.putString("host", hostname);
    p.putUShort("port", port);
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
    logf("config: saved (hostname %s, port %u)", g_settings.hostname.c_str(), g_settings.port);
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
