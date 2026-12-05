// LAN tools: ping sweep, ARP sweep and TCP port scan with service banners. They stay on the network and
// only reach hosts of the board's own subnet (or one host the user names).

#include <WiFi.h>
#include <esp_netif.h>
#include <esp_netif_net_stack.h>
#include <lwip/etharp.h>
#include <lwip/tcpip.h>

#include "net_util.h"
#include "tools.h"

namespace recon {
namespace {

constexpr int kMaxTargets = 254;

bool need_network(Ctx& ctx) {
    uint32_t ip, mask;
    if (own_net(ip, mask)) return true;
    ctx.error = "the board is not on a network";
    return false;
}

// Targets from params["ips"] (array of strings) or the board's subnet.
int targets_from(Ctx& ctx, uint32_t* out) {
    JsonArrayConst list = ctx.params["ips"];
    int n = 0;
    if (!list.isNull() && list.size()) {
        for (JsonVariantConst v : list) {
            uint32_t h;
            if (n < kMaxTargets && parse_ip(v.as<const char*>(), h)) out[n++] = h;
        }
        return n;
    }
    return subnet_targets(out, kMaxTargets);
}

}  // namespace

// ---- job: ping ----
// params: ips (optional list), timeout (ms, 300..3000), tries (1..3)

int ping_leaves(const JsonDocument&, String&) { return 0; }

void ping_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    static uint32_t targets[kMaxTargets];
    static uint32_t sent_at[kMaxTargets];
    static int16_t rtt[kMaxTargets];
    int n = targets_from(ctx, targets);
    int timeout = param_int(ctx.params, "timeout", 1000, 300, 3000);
    int tries = param_int(ctx.params, "tries", 2, 1, 3);
    for (int i = 0; i < n; i++) rtt[i] = -1;
    Pinger p;
    if (!p.open()) {
        ctx.error = "cannot open an ICMP socket";
        return;
    }
    auto drain = [&](uint32_t ms) {
        uint32_t from;
        uint16_t seq;
        while (p.receive(ms, from, seq) == 0) {
            if (seq < n && targets[seq] == from && rtt[seq] < 0) rtt[seq] = (int16_t)(millis() - sent_at[seq]);
            ms = 0;  // after the first reply only take what is already queued
        }
    };
    for (int t = 0; t < tries && !ctx.should_stop(); t++) {
        for (int i = 0; i < n && !ctx.should_stop(); i++) {
            if (rtt[i] >= 0) continue;
            sent_at[i] = millis();
            p.send(targets[i], (uint16_t)i);
            if (i % 8 == 7) drain(5);  // pace the sends and collect early replies
            ctx.progress = (uint8_t)((t * n + i + 1) * 100 / (tries * n));
        }
        uint32_t end = millis() + timeout;
        while ((int32_t)(end - millis()) > 0 && !ctx.should_stop()) drain(end - millis());
    }
    p.close();
    JsonArray hosts = ctx.result["hosts"].to<JsonArray>();
    for (int i = 0; i < n; i++) {
        if (rtt[i] < 0) continue;
        JsonObject o = hosts.add<JsonObject>();
        o["ip"] = ip_str(targets[i]);
        o["rtt"] = rtt[i];
    }
    ctx.result["swept"] = n;
}

// ---- job: arp ----
// Asks every address of the subnet for its MAC (ARP), a few at a time: lwIP's ARP table is small.

namespace {

constexpr int kArpBatch = 6;

struct ArpCall {
    struct netif* nif;
    ip4_addr_t ips[kArpBatch];
    int n;
    bool query;  // true: send requests; false: read the table
    uint8_t mac[kArpBatch][6];
    bool found[kArpBatch];
    SemaphoreHandle_t done;
};

void arp_in_tcpip(void* arg) {  // runs in the lwIP thread
    ArpCall* c = static_cast<ArpCall*>(arg);
    for (int i = 0; i < c->n; i++) {
        if (c->query) {
            etharp_request(c->nif, &c->ips[i]);
        } else {
            struct eth_addr* eth = nullptr;
            const ip4_addr_t* ip = nullptr;
            c->found[i] = etharp_find_addr(c->nif, &c->ips[i], &eth, &ip) >= 0 && eth;
            if (c->found[i]) memcpy(c->mac[i], eth->addr, 6);
        }
    }
    xSemaphoreGive(c->done);
}

struct netif* own_netif() {
    esp_netif_t* e = esp_netif_get_handle_from_ifkey(own_ap_mode() ? "WIFI_AP_DEF" : "WIFI_STA_DEF");
    return e ? static_cast<struct netif*>(esp_netif_get_netif_impl(e)) : nullptr;
}

}  // namespace

int arp_leaves(const JsonDocument&, String&) { return 0; }

void arp_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    static uint32_t targets[kMaxTargets];
    int n = targets_from(ctx, targets);
    struct netif* nif = own_netif();
    if (!nif) {
        ctx.error = "no network interface";
        return;
    }
    ArpCall c{};
    c.nif = nif;
    c.done = xSemaphoreCreateBinary();
    JsonArray hosts = ctx.result["hosts"].to<JsonArray>();
    for (int start = 0; start < n && !ctx.should_stop(); start += kArpBatch) {
        c.n = n - start < kArpBatch ? n - start : kArpBatch;
        for (int i = 0; i < c.n; i++) ip4_addr_set_u32(&c.ips[i], htonl(targets[start + i]));
        c.query = true;
        if (tcpip_callback(arp_in_tcpip, &c) != ERR_OK || xSemaphoreTake(c.done, pdMS_TO_TICKS(1000)) != pdTRUE) break;
        if (!sleep_checked(ctx, 300)) break;
        c.query = false;
        if (tcpip_callback(arp_in_tcpip, &c) != ERR_OK || xSemaphoreTake(c.done, pdMS_TO_TICKS(1000)) != pdTRUE) break;
        for (int i = 0; i < c.n; i++) {
            if (!c.found[i]) continue;
            JsonObject o = hosts.add<JsonObject>();
            o["ip"] = ip_str(targets[start + i]);
            o["mac"] = mac_str(c.mac[i]);
        }
        ctx.progress = (uint8_t)((start + c.n) * 100 / n);
    }
    vSemaphoreDelete(c.done);
    ctx.result["swept"] = n;
}

// ---- job: ports ----
// params: ip (required), ports ("common" | "all" | "1-1024" | "22,80,443"), banners (bool),
//         timeout (ms per connect, 200..3000)

namespace {

const uint16_t kCommon[] = {21,   22,   23,   25,   53,   80,   81,   88,   110,  111,  135,  139,  143,
                            389,  443,  445,  465,  515,  548,  554,  587,  631,  873,  993,  995,  1080,
                            1194, 1433, 1883, 2049, 2375, 3000, 3306, 3389, 5000, 5001, 5060, 5357, 5432,
                            5900, 6379, 6667, 7000, 8000, 8008, 8009, 8060, 8080, 8081, 8443, 8883, 8888,
                            9000, 9090, 9100, 9443, 10000, 32400, 49152, 62078};

const char* service_of(uint16_t port) {
    switch (port) {
        case 21: return "ftp";
        case 22: return "ssh";
        case 23: return "telnet";
        case 25: case 465: case 587: return "smtp";
        case 53: return "dns";
        case 80: case 81: case 8000: case 8008: case 8080: case 8081: case 8888: case 3000: case 5000:
        case 9000: case 9090: return "http";
        case 88: return "kerberos";
        case 110: return "pop3";
        case 111: return "rpcbind";
        case 135: return "msrpc";
        case 139: return "netbios";
        case 143: return "imap";
        case 389: return "ldap";
        case 443: case 8443: case 9443: case 5001: return "https";
        case 445: return "smb";
        case 515: return "lpd";
        case 548: return "afp";
        case 554: return "rtsp";
        case 631: return "ipp";
        case 873: return "rsync";
        case 993: return "imaps";
        case 995: return "pop3s";
        case 1080: return "socks";
        case 1194: return "openvpn";
        case 1433: return "mssql";
        case 1883: return "mqtt";
        case 2049: return "nfs";
        case 2375: return "docker";
        case 3306: return "mysql";
        case 3389: return "rdp";
        case 5060: return "sip";
        case 5357: return "wsd";
        case 5432: return "postgres";
        case 5900: return "vnc";
        case 6379: return "redis";
        case 6667: return "irc";
        case 7000: return "airplay";
        case 8009: return "cast";
        case 8060: return "roku";
        case 8883: return "mqtts";
        case 9100: return "jetdirect";
        case 10000: return "webmin";
        case 32400: return "plex";
        case 62078: return "iphone-sync";
        default: return "";
    }
}

bool is_http(uint16_t port) { return !strcmp(service_of(port), "http") || port == 7000 || port == 8060 || port == 32400; }
bool is_tls(uint16_t port) {
    const char* s = service_of(port);
    return !strcmp(s, "https") || !strcmp(s, "imaps") || !strcmp(s, "pop3s") || !strcmp(s, "mqtts");
}

// Reads what the service says within `ms` (up to `max` bytes).
int read_some(int fd, char* buf, int max, uint32_t ms, bool one_line) {
    int got = 0;
    uint32_t end = millis() + ms;
    while (got < max) {
        int32_t left = (int32_t)(end - millis());
        if (left <= 0) break;
        fd_set r;
        FD_ZERO(&r);
        FD_SET(fd, &r);
        timeval tv{left / 1000, (left % 1000) * 1000};
        if (select(fd + 1, &r, nullptr, nullptr, &tv) <= 0) break;
        int n = recv(fd, buf + got, max - got, 0);
        if (n <= 0) break;
        got += n;
        if (one_line && memchr(buf, '\n', got)) break;  // one line is enough for line protocols
    }
    return got;
}

String printable(const char* s, int n, int max) {
    String out;
    for (int i = 0; i < n && (int)out.length() < max; i++) {
        uint8_t c = (uint8_t)s[i];
        if (c == 0xFF && i + 2 < n) {  // telnet option negotiation
            i += 2;
            continue;
        }
        if (c == '\r' || c == '\n') {
            if (out.length()) break;
            continue;
        }
        if (c >= 0x20 && c < 0x7F) out += (char)c;
    }
    return out;
}

String header(const String& resp, const char* name) {
    String lower = resp;
    lower.toLowerCase();
    String key = String("\n") + name + ":";
    int at = lower.indexOf(key);
    if (at < 0) return "";
    int end = resp.indexOf('\n', at + 1);
    String v = resp.substring(at + key.length(), end < 0 ? resp.length() : end);
    v.trim();
    return v.substring(0, 80);
}

void banner(int fd, uint32_t ip, uint16_t port, JsonObject o) {
    static char buf[2048];
    set_recv_timeout(fd, 0);
    int flags = lwip_fcntl(fd, F_GETFL, 0);
    lwip_fcntl(fd, F_SETFL, flags & ~O_NONBLOCK);
    if (is_tls(port)) {
        o["tls"] = true;
        return;
    }
    if (is_http(port)) {
        String req = String("GET / HTTP/1.0\r\nHost: ") + ip_str(ip) + "\r\nUser-Agent: flipper-wifi-remote\r\n\r\n";
        send(fd, req.c_str(), req.length(), 0);
        int n = read_some(fd, buf, sizeof(buf) - 1, 1500, false);
        if (n <= 0) return;
        buf[n] = 0;
        String resp(buf);
        JsonObject h = o["http"].to<JsonObject>();
        h["status"] = printable(buf, n, 60);
        String server = header(resp, "server");
        if (server.length()) h["server"] = server;
        String lower = resp;
        lower.toLowerCase();
        int t = lower.indexOf("<title");
        if (t >= 0) {
            int gt = resp.indexOf('>', t);
            int end = lower.indexOf("</title", gt);
            if (gt > 0 && end > gt) {
                String title = resp.substring(gt + 1, end);
                title.trim();
                h["title"] = printable(title.c_str(), title.length(), 80);
            }
        }
        return;
    }
    int n = read_some(fd, buf, sizeof(buf) - 1, 1200, true);
    if (n > 0) {
        String line = printable(buf, n, 120);
        if (line.length()) o["banner"] = line;
    }
}

// Ports to scan from the "ports" parameter. all=true: 1..65535 without a list.
int port_list(const char* spec, uint16_t* out, int max, bool& all) {
    all = false;
    if (!spec || !*spec || !strcmp(spec, "common")) {
        int n = sizeof(kCommon) / sizeof(kCommon[0]);
        memcpy(out, kCommon, sizeof(kCommon));
        return n;
    }
    if (!strcmp(spec, "all")) {
        all = true;
        return 65535;
    }
    int n = 0;
    const char* p = spec;
    while (*p && n < max) {
        long a = strtol(p, const_cast<char**>(&p), 10), b = a;
        if (*p == '-') b = strtol(p + 1, const_cast<char**>(&p), 10);
        if (a < 1 || b > 65535 || b < a) return -1;
        for (long x = a; x <= b && n < max; x++) out[n++] = (uint16_t)x;
        if (*p == ',') p++;
        else if (*p) return -1;
    }
    return n;
}

}  // namespace

int ports_leaves(const JsonDocument& p, String& why) {
    uint32_t ip;
    if (!parse_ip(p["ip"] | "", ip)) {
        why = "ip: enter one IPv4 address";
        return -1;
    }
    return 0;
}

void ports_run(Ctx& ctx) {
    if (!need_network(ctx)) return;
    uint32_t ip = 0;
    parse_ip(ctx.params["ip"] | "", ip);
    static uint16_t list[4096];
    bool all;
    int total = port_list(ctx.params["ports"] | "common", list, 4096, all);
    if (total < 0) {
        ctx.error = "ports: use common, all, a range like 1-1024 or a list like 22,80,443";
        return;
    }
    bool banners = ctx.params["banners"] | true;
    int timeout = param_int(ctx.params, "timeout", 500, 200, 3000);
    constexpr int kSlots = 6;
    struct Slot {
        int fd = -1;
        uint16_t port = 0;
        uint32_t since = 0;
    } slots[kSlots];
    int next = 0, done = 0, closed = 0, filtered = 0;
    JsonArray open = ctx.result["open"].to<JsonArray>();
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_addr.s_addr = htonl(ip);
    auto finish = [&](Slot& s) {
        ::close(s.fd);
        s.fd = -1;
        done++;
    };
    while (done < total && !ctx.should_stop()) {
        for (auto& s : slots) {  // start connects in free slots
            if (s.fd >= 0 || next >= total) continue;
            s.port = all ? (uint16_t)(next + 1) : list[next];
            next++;
            s.fd = socket(AF_INET, SOCK_STREAM, 0);
            if (s.fd < 0) {  // out of sockets for now: retry this port later
                next--;
                break;
            }
            set_nonblocking(s.fd);
            to.sin_port = htons(s.port);
            s.since = millis();
            if (connect(s.fd, reinterpret_cast<sockaddr*>(&to), sizeof(to)) < 0 && errno != EINPROGRESS) {
                closed++;
                finish(s);
            }
        }
        fd_set w;
        FD_ZERO(&w);
        int maxfd = -1;
        for (auto& s : slots) {
            if (s.fd >= 0) {
                FD_SET(s.fd, &w);
                if (s.fd > maxfd) maxfd = s.fd;
            }
        }
        if (maxfd < 0) {  // no socket free right now
            delay(50);
            continue;
        }
        timeval tv{0, 30000};
        select(maxfd + 1, nullptr, &w, nullptr, &tv);
        for (auto& s : slots) {
            if (s.fd < 0) continue;
            if (FD_ISSET(s.fd, &w)) {
                int err = 0;
                socklen_t len = sizeof(err);
                getsockopt(s.fd, SOL_SOCKET, SO_ERROR, &err, &len);
                if (err == 0) {
                    JsonObject o = open.add<JsonObject>();
                    o["port"] = s.port;
                    const char* svc = service_of(s.port);
                    if (*svc) o["service"] = svc;
                    if (banners) banner(s.fd, ip, s.port, o);
                    JsonDocument ev;
                    ev["open"] = s.port;
                    ctx.event(ev);
                } else {
                    closed++;
                }
                finish(s);
            } else if (millis() - s.since > (uint32_t)timeout) {
                filtered++;
                finish(s);
            }
        }
        ctx.progress = (uint8_t)((uint64_t)done * 100 / total);
    }
    for (auto& s : slots) {
        if (s.fd >= 0) ::close(s.fd);
    }
    ctx.result["ip"] = ip_str(ip);
    ctx.result["scanned"] = done;
    ctx.result["closed"] = closed;
    ctx.result["filtered"] = filtered;
}

}  // namespace recon
