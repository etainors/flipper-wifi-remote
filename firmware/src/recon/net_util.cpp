#include "net_util.h"

#include <WiFi.h>
#include <esp_random.h>
#include <lwip/inet_chksum.h>
#include <lwip/netdb.h>

#include "jobs.h"

namespace recon {

bool own_net(uint32_t& ip, uint32_t& mask) {
    IPAddress a, m;
    if (own_ap_mode()) {
        a = WiFi.softAPIP();
        m = IPAddress(255, 255, 255, 0);
    } else {
        if (!station_connected()) return false;
        a = WiFi.localIP();
        m = WiFi.subnetMask();
    }
    ip = ntohl((uint32_t)a);
    mask = ntohl((uint32_t)m);
    return ip != 0;
}

int subnet_targets(uint32_t* out, int max) {
    uint32_t ip, mask;
    if (!own_net(ip, mask)) return 0;
    if (mask < 0xFFFFFF00) mask = 0xFFFFFF00;  // wider networks: sweep the /24 around the board only
    uint32_t net = ip & mask, bcast = net | ~mask;
    int n = 0;
    for (uint32_t h = net + 1; h < bcast && n < max; h++) {
        if (h != ip) out[n++] = h;
    }
    return n;
}

String ip_str(uint32_t h) {
    char b[16];
    snprintf(b, sizeof(b), "%lu.%lu.%lu.%lu", (unsigned long)(h >> 24), (unsigned long)((h >> 16) & 255),
             (unsigned long)((h >> 8) & 255), (unsigned long)(h & 255));
    return String(b);
}

bool parse_ip(const char* text, uint32_t& h) {
    unsigned a, b, c, d;
    char extra;
    if (!text || sscanf(text, "%u.%u.%u.%u%c", &a, &b, &c, &d, &extra) != 4) return false;
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    h = (a << 24) | (b << 16) | (c << 8) | d;
    return true;
}

bool set_nonblocking(int fd) {
    int flags = lwip_fcntl(fd, F_GETFL, 0);
    return flags >= 0 && lwip_fcntl(fd, F_SETFL, flags | O_NONBLOCK) >= 0;
}

void set_recv_timeout(int fd, uint32_t ms) {
    struct timeval tv;
    tv.tv_sec = ms / 1000;
    tv.tv_usec = (ms % 1000) * 1000;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
}

uint32_t now_ms() { return millis(); }

int http_get(uint32_t ip, uint16_t port, const char* path, char* buf, int max, uint32_t ms) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    set_recv_timeout(fd, ms);
    struct timeval tv{(long)(ms / 1000), (long)((ms % 1000) * 1000)};
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_port = htons(port);
    to.sin_addr.s_addr = htonl(ip);
    int got = -1;
    if (connect(fd, reinterpret_cast<sockaddr*>(&to), sizeof(to)) == 0) {
        String req = String("GET ") + path + " HTTP/1.0\r\nHost: " + ip_str(ip) + ":" + port +
                     "\r\nUser-Agent: flipper-wifi-remote\r\nConnection: close\r\n\r\n";
        if (send(fd, req.c_str(), req.length(), 0) == (int)req.length()) {
            got = 0;
            uint32_t end = millis() + ms;
            while (got < max - 1 && (int32_t)(end - millis()) > 0) {
                int n = recv(fd, buf + got, max - 1 - got, 0);
                if (n <= 0) break;
                got += n;
            }
            buf[got] = 0;
        }
    }
    ::close(fd);
    return got;
}

// ---- Pinger ----

namespace {
constexpr size_t kPayload = 16;
struct __attribute__((packed)) Echo {
    uint8_t type, code;
    uint16_t sum, id, seq;
    uint8_t data[kPayload];
};
}  // namespace

bool Pinger::open() {
    fd = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
    if (fd < 0) return false;
    ident = (uint16_t)esp_random();
    return true;
}

void Pinger::close() {
    if (fd >= 0) ::close(fd);
    fd = -1;
}

bool Pinger::send(uint32_t dst, uint16_t seq, uint8_t ttl) {
    int t = ttl;
    setsockopt(fd, IPPROTO_IP, IP_TTL, &t, sizeof(t));
    Echo e{};
    e.type = 8;  // echo request
    e.id = htons(ident);
    e.seq = htons(seq);
    memcpy(e.data, "flipper-wifi-rem", kPayload);
    e.sum = inet_chksum(&e, sizeof(e));
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_addr.s_addr = htonl(dst);
    return sendto(fd, &e, sizeof(e), 0, reinterpret_cast<sockaddr*>(&to), sizeof(to)) == (int)sizeof(e);
}

int Pinger::receive(uint32_t ms, uint32_t& from, uint16_t& seq) {
    uint32_t end = millis() + ms;
    uint8_t buf[128];
    for (;;) {
        int32_t left = (int32_t)(end - millis());
        if (left <= 0) return -1;
        set_recv_timeout(fd, left);
        sockaddr_in src{};
        socklen_t slen = sizeof(src);
        int n = recvfrom(fd, buf, sizeof(buf), 0, reinterpret_cast<sockaddr*>(&src), &slen);
        if (n <= 0) return -1;
        int ihl = (buf[0] & 0x0F) * 4;
        if (n < ihl + 8) continue;
        const uint8_t* icmp = buf + ihl;
        uint8_t type = icmp[0];
        from = ntohl(src.sin_addr.s_addr);
        if (type == 0) {  // echo reply: our id?
            if (((icmp[4] << 8) | icmp[5]) != ident) continue;
            seq = (icmp[6] << 8) | icmp[7];
            return 0;
        }
        if (type == 11 || type == 3) {  // carries the IP header and 8 bytes of our echo request
            const uint8_t* inner = icmp + 8;
            if (n < ihl + 8 + 20) continue;
            int iihl = (inner[0] & 0x0F) * 4;
            if (n < ihl + 8 + iihl + 8) continue;
            const uint8_t* orig = inner + iihl;
            if (orig[0] != 8 || ((orig[4] << 8) | orig[5]) != ident) continue;
            seq = (orig[6] << 8) | orig[7];
            return type;
        }
    }
}

}  // namespace recon
