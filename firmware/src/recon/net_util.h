#pragma once

// Small helpers around lwIP sockets for the LAN tools.

#include <Arduino.h>
#include <lwip/sockets.h>

namespace recon {

// The board's own address and netmask on its network (station, or its access point), host byte order.
// False when it has none.
bool own_net(uint32_t& ip, uint32_t& mask);

// Hosts to sweep: the board's subnet, limited to the /24 around the board's address. Host byte order,
// without the board itself, the network and the broadcast address. Returns the count.
int subnet_targets(uint32_t* out, int max);

String ip_str(uint32_t host_order);
bool parse_ip(const char* text, uint32_t& host_order);

// Socket helpers. ms timeouts; all return false on timeout or error.
bool set_nonblocking(int fd);
void set_recv_timeout(int fd, uint32_t ms);
uint32_t now_ms();

// Plain HTTP/1.0 GET (no TLS). Fills buf with the response (headers and start of the body), NUL-terminated.
// Returns the byte count, or -1 on failure.
int http_get(uint32_t ip, uint16_t port, const char* path, char* buf, int max, uint32_t ms);

// ICMP echo over a raw socket (ping sweep and traceroute).
struct Pinger {
    int fd = -1;
    uint16_t ident = 0;
    bool open();
    void close();
    bool send(uint32_t dst, uint16_t seq, uint8_t ttl = 64);
    // Next ICMP message for us within `ms`: echo reply (type 0) or time exceeded (type 11) / unreachable (3)
    // carrying our probe. Returns the ICMP type, or -1 on timeout.
    int receive(uint32_t ms, uint32_t& from, uint16_t& seq);
};

}  // namespace recon
