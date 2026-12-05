// Network diagnostics: DNS lookup, traceroute, a connectivity check, the RSSI history of the board's own
// connection and Wake-on-LAN.

#include <WiFi.h>
#include <esp_heap_caps.h>
#include <lwip/dns.h>
#include <lwip/netdb.h>

#include "net_util.h"
#include "tools.h"

namespace recon {
namespace {

// Resolves a name (or takes an IPv4 address). Fills up to `max` addresses; returns the count, -1 on error.
int resolve(const char* name, uint32_t* out, int max, uint32_t& ms) {
    uint32_t start = millis();
    if (parse_ip(name, out[0])) {
        ms = 0;
        return 1;
    }
    addrinfo hints{};
    hints.ai_family = AF_INET;
    addrinfo* res = nullptr;
    int err = lwip_getaddrinfo(name, nullptr, &hints, &res);
    ms = millis() - start;
    if (err || !res) return -1;
    int n = 0;
    for (addrinfo* a = res; a && n < max; a = a->ai_next) {
        uint32_t h = ntohl(reinterpret_cast<sockaddr_in*>(a->ai_addr)->sin_addr.s_addr);
        bool dup = false;
        for (int i = 0; i < n; i++) dup |= out[i] == h;
        if (!dup) out[n++] = h;
    }
    lwip_freeaddrinfo(res);
    return n;
}

bool valid_name(const char* s) {
    size_t n = strlen(s);
    if (!n || n > 253) return false;
    for (size_t i = 0; i < n; i++) {
        char c = s[i];
        if (!isalnum((unsigned char)c) && c != '.' && c != '-' && c != '_') return false;
    }
    return true;
}

int name_leaves(const JsonDocument& p, const char* key, String& why) {
    if (!valid_name(p[key] | "")) {
        why = String(key) + ": enter a host name or IPv4 address";
        return -1;
    }
    return 0;
}

bool need_network(Ctx& ctx) {
    uint32_t ip, mask;
    if (own_net(ip, mask)) return true;
    ctx.error = "the board is not on a network";
    return false;
}

void dns_servers(JsonObject out) {
    JsonArray a = out["dns_servers"].to<JsonArray>();
    for (int i = 0; i < DNS_MAX_SERVERS; i++) {
        const ip_addr_t* s = dns_getserver(i);
        if (s && !ip_addr_isany(s) && IP_IS_V4(s)) a.add(ip_str(ntohl(ip_2_ip4(s)->addr)));
    }
}

// Pings `dst` `count` times; returns replies and fills min/avg/max round trip times.
int ping_n(uint32_t dst, int count, int& lo, int& avg, int& hi, Ctx& ctx) {
    Pinger p;
    if (!p.open()) return -1;
    int got = 0, sum = 0;
    lo = 99999, hi = 0;
    for (int i = 0; i < count && !ctx.should_stop(); i++) {
        uint32_t t0 = millis();
        p.send(dst, (uint16_t)i);
        uint32_t from;
        uint16_t seq;
        for (;;) {
            int32_t left = 1000 - (int32_t)(millis() - t0);
            if (left <= 0 || p.receive(left, from, seq) < 0) break;
            if (from == dst && seq == i) {
                int rtt = millis() - t0;
                got++, sum += rtt;
                if (rtt < lo) lo = rtt;
                if (rtt > hi) hi = rtt;
                break;
            }
        }
        sleep_checked(ctx, 200);
    }
    p.close();
    avg = got ? sum / got : 0;
    if (!got) lo = 0;
    return got;
}

// ---- RSSI history ----
constexpr int kRssiSamples = 900;  // 15 minutes at 1 Hz
int8_t* g_rssi = nullptr;          // 0 = no sample (not connected)
uint32_t g_rssi_count = 0, g_rssi_last = 0;

}  // namespace

// ---- job: dns ---- params: name

int dns_leaves(const JsonDocument& p, String& why) { return name_leaves(p, "name", why); }

void dns_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    const char* name = ctx.params["name"] | "";
    uint32_t addrs[8], ms;
    int n = resolve(name, addrs, 8, ms);
    ctx.result["name"] = name;
    ctx.result["ms"] = ms;
    dns_servers(ctx.result.as<JsonObject>());
    if (n < 0) {
        ctx.error = "no such name (or no answer)";
        return;
    }
    JsonArray a = ctx.result["addresses"].to<JsonArray>();
    for (int i = 0; i < n; i++) a.add(ip_str(addrs[i]));
}

// ---- job: trace ---- params: host, max_hops (1..30)

int trace_leaves(const JsonDocument& p, String& why) { return name_leaves(p, "host", why); }

void trace_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    uint32_t dst, ms;
    if (resolve(ctx.params["host"] | "", &dst, 1, ms) < 1) {
        ctx.error = "cannot resolve the host";
        return;
    }
    int max_hops = param_int(ctx.params, "max_hops", 20, 1, 30);
    ctx.result["host"] = ctx.params["host"];
    ctx.result["ip"] = ip_str(dst);
    JsonArray hops = ctx.result["hops"].to<JsonArray>();
    Pinger p;
    if (!p.open()) {
        ctx.error = "cannot open an ICMP socket";
        return;
    }
    bool reached = false;
    for (int ttl = 1; ttl <= max_hops && !reached && !ctx.should_stop(); ttl++) {
        JsonObject hop = hops.add<JsonObject>();
        hop["ttl"] = ttl;
        JsonArray rtts = hop["ms"].to<JsonArray>();
        for (int probe = 0; probe < 3 && !ctx.should_stop(); probe++) {
            uint16_t want = (uint16_t)(ttl * 4 + probe);
            uint32_t t0 = millis();
            p.send(dst, want, (uint8_t)ttl);
            uint32_t from;
            uint16_t seq;
            int type = -1;
            for (;;) {
                int32_t left = 1000 - (int32_t)(millis() - t0);
                if (left <= 0) break;
                type = p.receive(left, from, seq);
                if (type < 0 || seq == want) break;
            }
            if (type < 0 || seq != want) {
                rtts.add(nullptr);
                continue;
            }
            rtts.add(millis() - t0);
            if (!hop["ip"]) hop["ip"] = ip_str(from);
            if (type == 0 || type == 3) reached = true;
        }
        JsonDocument ev;
        ev["hop"] = ttl;
        ev["ip"] = hop["ip"];
        ctx.event(ev);
        ctx.progress = (uint8_t)(ttl * 100 / max_hops);
    }
    p.close();
    ctx.result["reached"] = reached;
}

// ---- job: check ---- params: name (to resolve and connect to, port 443)

int check_leaves(const JsonDocument& p, String& why) {
    if (!p["name"].is<const char*>()) return 0;
    return name_leaves(p, "name", why);
}

void check_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    JsonObject r = ctx.result.to<JsonObject>();
    // 1. the router
    IPAddress gw = own_ap_mode() ? IPAddress() : WiFi.gatewayIP();
    if ((uint32_t)gw) {
        int lo, avg, hi;
        int got = ping_n(ntohl((uint32_t)gw), 5, lo, avg, hi, ctx);
        JsonObject g = r["gateway"].to<JsonObject>();
        g["ip"] = gw.toString();
        g["replies"] = got;
        g["sent"] = 5;
        g["min"] = lo, g["avg"] = avg, g["max"] = hi;
    }
    ctx.progress = 40;
    // 2. DNS
    const char* name = ctx.params["name"] | "example.com";
    uint32_t addr = 0, ms;
    JsonObject d = r["dns"].to<JsonObject>();
    d["name"] = name;
    dns_servers(d);
    int n = resolve(name, &addr, 1, ms);
    d["ok"] = n > 0;
    d["ms"] = ms;
    if (n > 0) d["ip"] = ip_str(addr);
    ctx.progress = 60;
    // 3. a TCP connection out (HTTPS port), three times
    if (n > 0 && !ctx.should_stop()) {
        JsonObject t = r["tcp"].to<JsonObject>();
        t["port"] = 443;
        JsonArray times = t["ms"].to<JsonArray>();
        for (int i = 0; i < 3 && !ctx.should_stop(); i++) {
            int fd = socket(AF_INET, SOCK_STREAM, 0);
            if (fd < 0) break;
            timeval tv{3, 0};
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
            sockaddr_in to{};
            to.sin_family = AF_INET;
            to.sin_port = htons(443);
            to.sin_addr.s_addr = htonl(addr);
            uint32_t t0 = millis();
            if (connect(fd, reinterpret_cast<sockaddr*>(&to), sizeof(to)) == 0) times.add(millis() - t0);
            else times.add(nullptr);
            ::close(fd);
        }
    }
    if (station_connected()) {
        r["rssi"] = WiFi.RSSI();
        r["channel"] = home_channel();
    }
    ctx.progress = 100;
}

// ---- RSSI history ----

void rssi_tick(bool radio_busy) {
    if (millis() - g_rssi_last < 1000) return;
    g_rssi_last = millis();
    if (!g_rssi) {
        g_rssi = static_cast<int8_t*>(heap_caps_calloc(kRssiSamples, 1, MALLOC_CAP_SPIRAM));
        if (!g_rssi) return;
    }
    int8_t v = 0;
    if (!radio_busy && station_connected()) {
        int r = WiFi.RSSI();
        v = r < -127 ? -127 : r > -1 ? -1 : r;
    }
    g_rssi[g_rssi_count++ % kRssiSamples] = v;
}

void rssi_history(JsonDocument& out) {
    out["interval_ms"] = 1000;
    out["uptime_ms"] = g_rssi_last;
    JsonArray a = out["samples"].to<JsonArray>();  // oldest first; null = not connected
    if (!g_rssi) return;
    uint32_t n = g_rssi_count < kRssiSamples ? g_rssi_count : kRssiSamples;
    for (uint32_t i = g_rssi_count - n; i < g_rssi_count; i++) {
        int8_t v = g_rssi[i % kRssiSamples];
        if (v) a.add(v);
        else a.add(nullptr);
    }
}

// ---- Wake-on-LAN ----

bool wol_send(const char* mac_text, String& why) {
    uint8_t mac[6];
    if (!parse_mac(mac_text, mac)) {
        why = "enter a MAC address like AA:BB:CC:DD:EE:FF";
        return false;
    }
    uint32_t ip, mask;
    if (!own_net(ip, mask)) {
        why = "the board is not on a network";
        return false;
    }
    uint8_t pkt[102];
    memset(pkt, 0xFF, 6);
    for (int i = 0; i < 16; i++) memcpy(pkt + 6 + i * 6, mac, 6);
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) {
        why = "no socket";
        return false;
    }
    int on = 1;
    setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &on, sizeof(on));
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_addr.s_addr = htonl(ip | ~mask);  // the subnet's broadcast address
    bool ok = true;
    for (uint16_t port : {9, 7}) {
        to.sin_port = htons(port);
        ok &= sendto(fd, pkt, sizeof(pkt), 0, reinterpret_cast<sockaddr*>(&to), sizeof(to)) == (int)sizeof(pkt);
    }
    ::close(fd);
    if (!ok) why = "sending failed";
    return ok;
}

}  // namespace recon
