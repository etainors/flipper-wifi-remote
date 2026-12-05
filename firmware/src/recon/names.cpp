// Device names on the LAN: mDNS services, SSDP/UPnP descriptions and NetBIOS names. Read only; the board
// asks the way any phone or computer on the network does.

#include <WiFi.h>
#include <mdns.h>

#include "net_util.h"
#include "tools.h"

namespace recon {
namespace {

// Entry for one address in result["hosts"] (an object keyed by IP).
JsonObject host_of(Ctx& ctx, const String& ip) {
    JsonObject hosts = ctx.result["hosts"];
    JsonObject h = hosts[ip];
    if (h.isNull()) h = hosts[ip].to<JsonObject>();
    return h;
}

void add_unique(JsonObject h, const char* key, const char* value) {
    if (!value || !*value) return;
    JsonArray a = h[key].is<JsonArray>() ? h[key].as<JsonArray>() : h[key].to<JsonArray>();
    for (JsonVariant v : a) {
        if (!strcmp(v.as<const char*>(), value)) return;
    }
    if (a.size() < 12) a.add(value);
}

// ---- mDNS ----

const char* const kServices[] = {"_http",      "_https",         "_googlecast", "_airplay",   "_raop",
                                 "_ipp",       "_printer",       "_pdl-datastream", "_hap", "_smb",
                                 "_afpovertcp", "_ssh",          "_spotify-connect", "_companion-link",
                                 "_device-info", "_workstation", "_sonos",      "_matter",    "_homekit",
                                 "_esphomelib", "_arduino",      "_mqtt",       "_amzn-wplay", "_androidtvremote2"};

void mdns_names(Ctx& ctx, uint32_t ms) {
    int i = 0, total = sizeof(kServices) / sizeof(kServices[0]);
    for (const char* svc : kServices) {
        if (ctx.should_stop()) return;
        ctx.progress = (uint8_t)(++i * 50 / total);
        mdns_result_t* res = nullptr;
        if (mdns_query_ptr(svc, "_tcp", ms, 20, &res) != ESP_OK) continue;
        for (mdns_result_t* r = res; r; r = r->next) {
            for (mdns_ip_addr_t* a = r->addr; a; a = a->next) {
                if (a->addr.type != ESP_IPADDR_TYPE_V4) continue;
                JsonObject h = host_of(ctx, ip_str(ntohl(a->addr.u_addr.ip4.addr)));
                if (r->hostname && !h["hostname"]) h["hostname"] = String(r->hostname) + ".local";
                if (r->instance_name && !h["name"]) h["name"] = r->instance_name;
                add_unique(h, "services", svc + 1);
                for (size_t t = 0; t < r->txt_count; t++) {
                    const char* k = r->txt[t].key;
                    const char* v = r->txt[t].value;
                    if (!k || !v || !*v) continue;
                    if (!strcmp(k, "fn")) h["name"] = v;  // Cast friendly name beats the instance id
                    else if ((!strcmp(k, "md") || !strcmp(k, "model") || !strcmp(k, "am") || !strcmp(k, "ty")) &&
                             !h["model"])
                        h["model"] = v;
                }
            }
        }
        mdns_query_results_free(res);
    }
}

// ---- SSDP ----

String between(const String& s, const char* open, const char* close) {
    int a = s.indexOf(open);
    if (a < 0) return "";
    a += strlen(open);
    int b = s.indexOf(close, a);
    if (b < 0) return "";
    String v = s.substring(a, b);
    v.trim();
    return v.substring(0, 80);
}

String ssdp_header(const String& resp, const char* name) {
    String lower = resp;
    lower.toLowerCase();
    int at = lower.indexOf(String("\n") + name + ":");
    if (at < 0) return "";
    at += strlen(name) + 2;
    int end = resp.indexOf('\r', at);
    String v = resp.substring(at, end < 0 ? resp.length() : end);
    v.trim();
    return v;
}

void ssdp_names(Ctx& ctx, uint32_t ms) {
    uint32_t own, mask;
    if (!own_net(own, mask)) return;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return;
    const char* req =
        "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: "
        "ssdp:all\r\n\r\n";
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_port = htons(1900);
    to.sin_addr.s_addr = inet_addr("239.255.255.250");
    for (int i = 0; i < 2; i++) sendto(fd, req, strlen(req), 0, reinterpret_cast<sockaddr*>(&to), sizeof(to));
    static char buf[1024];
    constexpr int kMaxLoc = 16;
    String locations[kMaxLoc];
    uint32_t loc_ip[kMaxLoc];
    int nloc = 0;
    uint32_t end = millis() + ms;
    while ((int32_t)(end - millis()) > 0 && !ctx.should_stop()) {
        set_recv_timeout(fd, end - millis());
        sockaddr_in src{};
        socklen_t sl = sizeof(src);
        int n = recvfrom(fd, buf, sizeof(buf) - 1, 0, reinterpret_cast<sockaddr*>(&src), &sl);
        if (n <= 0) break;
        buf[n] = 0;
        String resp(buf);
        uint32_t from = ntohl(src.sin_addr.s_addr);
        JsonObject h = host_of(ctx, ip_str(from));
        String server = ssdp_header(resp, "server");
        if (server.length() && !h["server"]) h["server"] = server.substring(0, 80);
        String st = ssdp_header(resp, "st");
        if (st.startsWith("urn:") && st.indexOf(":device:") > 0) {
            int a = st.lastIndexOf(':', st.length() - 3);  // urn:schemas-upnp-org:device:MediaRenderer:1
            String kind = st.substring(a + 1);
            int colon = kind.indexOf(':');
            if (colon > 0) kind = kind.substring(0, colon);
            add_unique(h, "upnp", kind.c_str());
        }
        String loc = ssdp_header(resp, "location");
        uint32_t lip;
        int s = loc.indexOf("://"), e = loc.indexOf(':', s + 3), sl2 = loc.indexOf('/', s + 3);
        String host = s > 0 ? loc.substring(s + 3, e > 0 && (sl2 < 0 || e < sl2) ? e : sl2) : "";
        // Only fetch descriptions from the sender itself, on the board's own subnet.
        if (!loc.startsWith("http://") || !parse_ip(host.c_str(), lip) || lip != from || (lip & mask) != (own & mask))
            continue;
        bool known = false;
        for (int i = 0; i < nloc; i++) known |= loc_ip[i] == lip;
        if (!known && nloc < kMaxLoc) {
            locations[nloc] = loc;
            loc_ip[nloc++] = lip;
        }
    }
    ::close(fd);
    for (int i = 0; i < nloc && !ctx.should_stop(); i++) {
        ctx.progress = (uint8_t)(60 + i * 25 / nloc);
        int s0 = locations[i].indexOf("://") + 3, slash = locations[i].indexOf('/', s0);
        int colon = locations[i].indexOf(':', s0);
        uint16_t port = colon > 0 && (slash < 0 || colon < slash) ? locations[i].substring(colon + 1).toInt() : 80;
        String path = slash > 0 ? locations[i].substring(slash) : "/";
        static char page[4096];
        int got = http_get(loc_ip[i], port, path.c_str(), page, sizeof(page), 1500);
        if (got > 12 && !strncmp(page + 9, "200", 3)) {
            String xml(page);
            JsonObject h = host_of(ctx, ip_str(loc_ip[i]));
            String v = between(xml, "<friendlyName>", "</friendlyName>");
            if (v.length()) h["name"] = v;
            v = between(xml, "<manufacturer>", "</manufacturer>");
            if (v.length()) h["manufacturer"] = v;
            v = between(xml, "<modelName>", "</modelName>");
            if (v.length()) {
                String num = between(xml, "<modelNumber>", "</modelNumber>");
                h["model"] = num.length() && num != v ? v + " " + num : v;
            }
        }
    }
}

// ---- NetBIOS ----

void netbios_names(Ctx& ctx, uint32_t ms) {
    static uint32_t targets[254];
    int n = subnet_targets(targets, 254);
    if (!n) return;
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return;
    // Node status request for the name "*".
    uint8_t q[50] = {0x13, 0x37, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20, 'C', 'K'};
    for (int i = 15; i < 45; i++) q[i] = 'A';
    q[45] = 0;
    q[46] = 0x00, q[47] = 0x21, q[48] = 0x00, q[49] = 0x01;
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_port = htons(137);
    for (int i = 0; i < n && !ctx.should_stop(); i++) {
        to.sin_addr.s_addr = htonl(targets[i]);
        sendto(fd, q, sizeof(q), 0, reinterpret_cast<sockaddr*>(&to), sizeof(to));
        if (i % 16 == 15) delay(5);
    }
    static uint8_t buf[600];
    uint32_t end = millis() + ms;
    while ((int32_t)(end - millis()) > 0 && !ctx.should_stop()) {
        set_recv_timeout(fd, end - millis());
        sockaddr_in src{};
        socklen_t sl = sizeof(src);
        int len = recvfrom(fd, buf, sizeof(buf), 0, reinterpret_cast<sockaddr*>(&src), &sl);
        if (len <= 12) break;
        int p = 12;  // skip the answer name: labels or a pointer
        while (p < len && buf[p]) {
            if ((buf[p] & 0xC0) == 0xC0) {
                p++;
                break;
            }
            p += buf[p] + 1;
        }
        p += 1 + 2 + 2 + 4 + 2;  // end of name, type, class, ttl, rdlength
        if (p >= len) continue;
        int count = buf[p++];
        String name, group;
        for (int k = 0; k < count && p + 18 <= len; k++, p += 18) {
            char nm[16];
            memcpy(nm, buf + p, 15);
            nm[15] = 0;
            for (int j = 14; j >= 0 && nm[j] == ' '; j--) nm[j] = 0;
            uint8_t suffix = buf[p + 15];
            bool is_group = buf[p + 16] & 0x80;
            if (suffix == 0x00 && !is_group && !name.length()) name = nm;
            if (suffix == 0x00 && is_group && !group.length()) group = nm;
        }
        if (!name.length()) continue;
        JsonObject h = host_of(ctx, ip_str(ntohl(src.sin_addr.s_addr)));
        h["netbios"] = name;
        if (group.length()) h["workgroup"] = group;
    }
    ::close(fd);
}

}  // namespace

// ---- job: names ----
// params: mdns, ssdp, netbios (bool, all on by default), wait (ms per mDNS query, 300..2000)

int names_leaves(const JsonDocument&, String&) { return 0; }

void names_run(Ctx& ctx) {
    uint32_t ip, mask;
    if (!own_net(ip, mask)) {
        ctx.error = "the board is not on a network";
        return;
    }
    ctx.result["hosts"].to<JsonObject>();
    uint32_t wait = param_int(ctx.params, "wait", 700, 300, 2000);
    if (ctx.params["mdns"] | true) mdns_names(ctx, wait);
    if (ctx.params["netbios"] | true) netbios_names(ctx, 1500);
    if (ctx.params["ssdp"] | true) ssdp_names(ctx, 3000);
    ctx.progress = 100;
}

}  // namespace recon
