// Expansion Module protocol client (Flipper Zero firmware 1.x, applications/services/expansion/).
//
// Runs one FreeRTOS task that owns the UART to the Flipper. It performs the handshake (pull the
// Flipper's RX low, baud rate negotiation, StartRpc), keeps the link alive with heartbeats, confirms
// every received frame with a Status frame, and reconnects whenever the link drops.
//
// RPC bytes are never decoded. Bytes from the Flipper are split at varint length boundaries so that
// whole RPC messages can be forwarded; everything else is passed through unchanged.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace expansion {

// Events delivered to the web side, in order. RPC messages and status changes share one queue, so a
// client never sees bytes of an old RPC session after the status that starts a new one.
enum EventType : uint8_t {
    EventRpc = 0,     // payload: one RPC message (or a raw chunk, see expansion.cpp)
    EventStatus = 1,  // payload: flags byte (bit0 flipper link up, bit1 rpc session open) + reason text
};

struct Stats {
    uint32_t baud;              // baud rate in use (0 while the link is down)
    uint32_t requested_baud;    // baud rate asked for in the next handshake
    uint32_t handshakes;        // successful handshakes
    uint32_t handshake_failures;
    uint32_t link_drops;        // links lost after a successful handshake
    uint32_t frames_tx, frames_rx;
    uint32_t rpc_bytes_tx, rpc_bytes_rx;  // RPC payload bytes to / from the Flipper
    uint32_t checksum_errors, ack_timeouts, rx_timeouts, nacks;
    uint32_t dropped_events;    // events lost because the web side did not keep up
    uint32_t tx_overflows;      // web-side writes refused because the transmit buffer was full
    char last_error[32];
};

// Starts the link task. tx_pin/rx_pin are the board's pins wired to the Flipper's RX/TX.
void begin(int uart_num, int tx_pin, int rx_pin, uint32_t baud);

bool flipper_up();
bool rpc_up();

// Queue RPC bytes for the Flipper. Dropped (returns false) while no RPC session is open, or when the
// transmit buffer cannot take all of them.
bool write(const uint8_t* data, size_t size);

// Free space and total size of the transmit buffer (web -> Flipper), for the web app's flow control.
size_t tx_free();
size_t tx_size();

// Stop and start the RPC session (drops streams and requests in flight). Status events carry `reason`.
void restart_rpc(const char* reason);

// Drop the link and reconnect at another baud rate (used for measurements).
void set_baud(uint32_t baud);

// Take the next event. Returns nullptr when there is none. The caller must release() it.
const uint8_t* next_event(EventType* type, size_t* size);
void release(const uint8_t* event);

Stats stats();

}  // namespace expansion
