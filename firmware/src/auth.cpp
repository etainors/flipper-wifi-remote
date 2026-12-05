#include "auth.h"

#include <esp_attr.h>
#include <esp_random.h>
#include <esp_system.h>

#include "config.h"
#include "log.h"

namespace auth {
namespace {

constexpr int kSlots = 4;                          // concurrent logins (devices); the oldest is replaced
constexpr uint32_t kIdleMs = 12UL * 3600 * 1000;   // a token expires after 12 h without use
constexpr uint32_t kMaxBlockMs = 60 * 1000;

struct Slot {
    char token[33];
    uint32_t last_used;
};

Slot g_slots[kSlots];
uint32_t g_failures = 0;
uint32_t g_blocked_until = 0;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

// Sessions carried over a software restart. RTC memory is not cleared by a software reset (nor by the
// bootloader when it rolls back to the previous slot), but holds garbage after power-on: magic + checksum.
struct Kept {
    uint32_t magic;
    struct {
        char token[33];
        uint32_t age_ms;  // time since last use at the restart
    } slots[kSlots];
    uint32_t sum;
};
constexpr uint32_t kKeptMagic = 0x46575231;  // "FWR1"
RTC_NOINIT_ATTR Kept g_kept;

uint32_t kept_sum() {
    uint32_t h = 2166136261u;  // FNV-1a over everything before `sum`
    const uint8_t* p = reinterpret_cast<const uint8_t*>(&g_kept);
    for (size_t i = 0; i < offsetof(Kept, sum); i++) h = (h ^ p[i]) * 16777619u;
    return h;
}

bool equal(const char* a, const char* b) {  // constant time for equal lengths
    size_t la = strlen(a), lb = strlen(b);
    uint8_t diff = la != lb;
    for (size_t i = 0; i < la && i < lb; i++) diff |= a[i] ^ b[i];
    return diff == 0;
}

int find(const String& token) {
    if (token.length() != 32) return -1;
    uint32_t now = millis();
    for (int i = 0; i < kSlots; i++) {
        if (!g_slots[i].token[0]) continue;
        if (now - g_slots[i].last_used > kIdleMs) {
            g_slots[i].token[0] = 0;
            continue;
        }
        if (equal(g_slots[i].token, token.c_str())) return i;
    }
    return -1;
}

}  // namespace

LoginResult verify(const String& password, uint32_t& retry_s) {
    if (!config::get().has_admin) return LoginNoPassword;
    uint32_t now = millis();
    if ((int32_t)(g_blocked_until - now) > 0) {
        retry_s = (g_blocked_until - now + 999) / 1000;
        return LoginThrottled;
    }
    if (!config::check_admin(password)) {
        g_failures++;
        uint32_t block = 1000UL << min<uint32_t>(g_failures - 1, 6);
        g_blocked_until = millis() + min(block, kMaxBlockMs);
        retry_s = (min(block, kMaxBlockMs) + 999) / 1000;
        logf("auth: wrong password (%lu failures)", (unsigned long)g_failures);
        return LoginBadPassword;
    }
    g_failures = 0;
    return LoginOk;
}

LoginResult login(const String& password, String& token, uint32_t& retry_s) {
    LoginResult r = verify(password, retry_s);
    if (r != LoginOk) return r;

    uint8_t raw[16];
    esp_fill_random(raw, sizeof(raw));
    char hex[33];
    for (int i = 0; i < 16; i++) snprintf(hex + 2 * i, 3, "%02x", raw[i]);

    portENTER_CRITICAL(&g_mux);
    int slot = 0;
    for (int i = 0; i < kSlots; i++) {
        if (!g_slots[i].token[0]) { slot = i; break; }
        if (g_slots[i].last_used < g_slots[slot].last_used) slot = i;
    }
    memcpy(g_slots[slot].token, hex, sizeof(hex));
    g_slots[slot].last_used = millis();
    portEXIT_CRITICAL(&g_mux);
    token = hex;
    logf("auth: login (slot %d)", slot);
    return LoginOk;
}

int check(const String& token) {
    portENTER_CRITICAL(&g_mux);
    int slot = find(token);
    if (slot >= 0) g_slots[slot].last_used = millis();
    portEXIT_CRITICAL(&g_mux);
    return slot;
}

int logout(const String& token) {
    portENTER_CRITICAL(&g_mux);
    int slot = find(token);
    if (slot >= 0) g_slots[slot].token[0] = 0;
    portEXIT_CRITICAL(&g_mux);
    return slot;
}

void logout_all() {
    portENTER_CRITICAL(&g_mux);
    for (auto& s : g_slots) s.token[0] = 0;
    portEXIT_CRITICAL(&g_mux);
}

void begin() {
    bool valid = g_kept.magic == kKeptMagic && g_kept.sum == kept_sum();
    int n = 0;
    if (valid && esp_reset_reason() == ESP_RST_SW) {
        uint32_t now = millis();
        for (int i = 0; i < kSlots; i++) {
            auto& k = g_kept.slots[i];
            k.token[32] = 0;
            if (strlen(k.token) != 32 || k.age_ms > kIdleMs) continue;
            memcpy(g_slots[i].token, k.token, sizeof(k.token));
            g_slots[i].last_used = now - k.age_ms;
            n++;
        }
    }
    memset(&g_kept, 0, sizeof(g_kept));  // use once
    if (n) logf("auth: %d session(s) kept over the restart", n);
}

void keep_for_restart() {
    portENTER_CRITICAL(&g_mux);
    uint32_t now = millis();
    memset(&g_kept, 0, sizeof(g_kept));
    for (int i = 0; i < kSlots; i++) {
        if (!g_slots[i].token[0] || now - g_slots[i].last_used > kIdleMs) continue;
        memcpy(g_kept.slots[i].token, g_slots[i].token, sizeof(g_slots[i].token));
        g_kept.slots[i].age_ms = now - g_slots[i].last_used;
    }
    g_kept.magic = kKeptMagic;
    g_kept.sum = kept_sum();
    portEXIT_CRITICAL(&g_mux);
}

String bearer(const String& header) {
    if (!header.startsWith("Bearer ")) return String();
    String t = header.substring(7);
    t.trim();
    return t;
}

}  // namespace auth
