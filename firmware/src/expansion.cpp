#include "expansion.h"

#include <esp_heap_caps.h>

#include <Arduino.h>
#include <driver/uart.h>
#include <freertos/FreeRTOS.h>
#include <freertos/ringbuf.h>
#include <freertos/stream_buffer.h>
#include <freertos/task.h>
#include <rom/ets_sys.h>
#include <string.h>

#include "log.h"

namespace expansion {
namespace {

// Protocol constants (documentation/ExpansionModules.md, expansion_protocol.h).
constexpr uint32_t kHandshakeBaud = 9600;
constexpr uint32_t kTimeoutMs = 250;      // Tto: inactivity timeout on both sides
constexpr uint32_t kBaudDeadTimeMs = 25;  // Tdt: silence after a baud rate change
constexpr size_t kMaxData = 64;

// Our own timing choices.
constexpr uint32_t kHeartbeatIdleMs = 100;  // send a heartbeat after this long without sending
constexpr uint32_t kLinkLostMs = 400;       // no frame from the Flipper for this long: link is gone
constexpr uint32_t kControlAckMs = 1000;    // StopRpc/StartRpc may take a moment on the Flipper
constexpr uint32_t kPartialFrameMs = 50;    // a started frame must complete within this time
constexpr uint32_t kPulseUs = 100;          // length of the RX pull-down that wakes the Flipper

constexpr size_t kTxBufferSize = 128 * 1024;    // web -> Flipper RPC bytes, in PSRAM
constexpr size_t kEventBufferSize = 48 * 1024;  // Flipper -> web events
constexpr size_t kAssemblySize = 4096;          // largest RPC message forwarded in one piece

enum FrameType : uint8_t { Heartbeat = 1, Status = 2, BaudRate = 3, Control = 4, Data = 5 };
enum ControlCommand : uint8_t { StartRpc = 0, StopRpc = 1 };
enum StatusCode : uint8_t { StatusOk = 0, StatusUnknown = 1, StatusBadBaud = 2 };

struct Frame {
    uint8_t type;
    uint8_t size;              // content size (Data: payload size)
    uint8_t content[kMaxData];  // Status/Control: 1 byte, BaudRate: 4 bytes, Data: payload
};

// Byte-wise frame decoder.
class Parser {
public:
    enum Result { Incomplete, Complete, Error };

    void reset() { pos_ = 0; }
    bool busy() const { return pos_ > 0; }
    uint32_t started() const { return started_; }

    Result feed(uint8_t b, Frame& out) {
        if (pos_ == 0) started_ = millis();
        buf_[pos_++] = b;
        size_t total;
        switch (buf_[0]) {
            case Heartbeat: total = 2; break;
            case Status:
            case Control: total = 3; break;
            case BaudRate: total = 6; break;
            case Data:
                if (pos_ < 2) return Incomplete;
                if (buf_[1] > kMaxData) return fail();
                total = 3 + buf_[1];
                break;
            default: return fail();
        }
        if (pos_ < total) return Incomplete;
        uint8_t sum = 0;
        for (size_t i = 0; i + 1 < total; i++) sum ^= buf_[i];
        pos_ = 0;
        if (sum != buf_[total - 1]) return Error;
        out.type = buf_[0];
        if (out.type == Data) {
            out.size = buf_[1];
            memcpy(out.content, buf_ + 2, out.size);
        } else {
            out.size = total - 2;
            memcpy(out.content, buf_ + 1, out.size);
        }
        return Complete;
    }

private:
    Result fail() {
        pos_ = 0;
        return Error;
    }
    uint8_t buf_[3 + kMaxData];
    size_t pos_ = 0;
    uint32_t started_ = 0;
};

uart_port_t g_port;
StreamBufferHandle_t g_tx;
RingbufHandle_t g_events;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

volatile bool g_flipper = false;
volatile bool g_rpc = false;
volatile bool g_relink = false;
volatile bool g_restart = false;
char g_restart_reason[24];
uint32_t g_baud;  // requested
Stats g_stats;

Parser g_parser;
uint32_t g_last_tx, g_last_rx;

// ------------------------------------------------------------------ helpers --

#define STAT_INC(field)          \
    do {                         \
        portENTER_CRITICAL(&g_mux); \
        g_stats.field++;         \
        portEXIT_CRITICAL(&g_mux);  \
    } while (0)

void set_error(const char* text) {
    portENTER_CRITICAL(&g_mux);
    strlcpy(g_stats.last_error, text, sizeof(g_stats.last_error));
    portEXIT_CRITICAL(&g_mux);
}

bool emit(EventType type, const uint8_t* data, size_t size) {
    void* item = nullptr;
    if (xRingbufferSendAcquire(g_events, &item, size + 1, 0) != pdTRUE) {
        STAT_INC(dropped_events);
        return false;
    }
    uint8_t* p = static_cast<uint8_t*>(item);
    p[0] = type;
    memcpy(p + 1, data, size);
    xRingbufferSendComplete(g_events, item);
    return true;
}

void emit_status(const char* reason) {
    uint8_t buf[40];
    buf[0] = (g_flipper ? 1 : 0) | (g_rpc ? 2 : 0);
    size_t n = strlcpy(reinterpret_cast<char*>(buf + 1), reason, sizeof(buf) - 1);
    if (n > sizeof(buf) - 2) n = sizeof(buf) - 2;
    emit(EventStatus, buf, n + 1);
    logf("link: flipper=%d rpc=%d (%s)", g_flipper, g_rpc, reason);
}

void send_frame(uint8_t type, const uint8_t* content, size_t size) {
    uint8_t buf[3 + kMaxData];
    size_t n = 0;
    buf[n++] = type;
    if (type == Data) buf[n++] = size;
    memcpy(buf + n, content, size);
    n += size;
    uint8_t sum = 0;
    for (size_t i = 0; i < n; i++) sum ^= buf[i];
    buf[n++] = sum;
    uart_write_bytes(g_port, reinterpret_cast<const char*>(buf), n);
    g_last_tx = millis();
    STAT_INC(frames_tx);
}

void send_status(uint8_t code) { send_frame(Status, &code, 1); }
void send_control(uint8_t command) { send_frame(Control, &command, 1); }

// Blocks until a frame arrives or `ms` passes. Used during the handshake only.
bool wait_frame(Frame& f, uint32_t ms) {
    uint32_t start = millis();
    uint8_t b;
    while (millis() - start < ms) {
        if (uart_read_bytes(g_port, &b, 1, 1) != 1) continue;
        Parser::Result r = g_parser.feed(b, f);
        if (r == Parser::Complete) {
            g_last_rx = millis();
            STAT_INC(frames_rx);
            return true;
        }
        if (r == Parser::Error) STAT_INC(checksum_errors);
    }
    g_parser.reset();
    return false;
}

void drain_tx() {
    uint8_t scratch[64];
    while (xStreamBufferReceive(g_tx, scratch, sizeof(scratch), 0) > 0) {
    }
}

// ------------------------------------------------- RPC message assembly --
// Splits the byte stream from the Flipper at varint length boundaries. A message longer than the
// assembly buffer is passed through in raw chunks (the web app reassembles by itself).

class Assembler {
public:
    void reset() {
        len_ = 0;
        raw_left_ = 0;
    }

    void push(const uint8_t* data, size_t size) {
        while (size) {
            if (raw_left_) {
                size_t n = size < raw_left_ ? size : raw_left_;
                emit(EventRpc, data, n);
                raw_left_ -= n;
                data += n;
                size -= n;
                continue;
            }
            size_t n = sizeof(buf_) - len_;
            if (n > size) n = size;
            memcpy(buf_ + len_, data, n);
            len_ += n;
            data += n;
            size -= n;
            split();
        }
    }

private:
    void split() {
        for (;;) {
            uint32_t value = 0;
            size_t pos = 0;
            int shift = 0;
            bool complete = false;
            while (pos < len_ && pos < 5) {
                uint8_t b = buf_[pos++];
                value |= uint32_t(b & 0x7f) << shift;
                shift += 7;
                if (!(b & 0x80)) {
                    complete = true;
                    break;
                }
            }
            if (!complete) {
                if (pos >= 5) flush_raw(0);  // not a varint: give up on splitting
                return;
            }
            size_t total = pos + value;
            if (total > sizeof(buf_)) {
                flush_raw(total);
                return;
            }
            if (len_ < total) return;
            emit(EventRpc, buf_, total);
            memmove(buf_, buf_ + total, len_ - total);
            len_ -= total;
        }
    }

    void flush_raw(size_t total) {
        emit(EventRpc, buf_, len_);
        raw_left_ = total > len_ ? total - len_ : 0;
        len_ = 0;
    }

    uint8_t buf_[kAssemblySize];
    size_t len_ = 0;
    size_t raw_left_ = 0;
};

Assembler g_assembler;

// ---------------------------------------------------------------- handshake --

bool handshake(uint32_t baud) {
    uart_set_baudrate(g_port, kHandshakeBaud);
    uart_flush_input(g_port);
    g_parser.reset();

    // Wake the Flipper: a short low pulse on its RX line (our TX). The Flipper's detection is
    // edge-triggered; the pulse must be over before it enables its UART receiver.
    uart_set_line_inverse(g_port, UART_SIGNAL_TXD_INV);
    ets_delay_us(kPulseUs);
    uart_set_line_inverse(g_port, UART_SIGNAL_INV_DISABLE);

    Frame f;
    if (!wait_frame(f, 100) || f.type != Heartbeat) return false;

    uint8_t rate[4] = {uint8_t(baud), uint8_t(baud >> 8), uint8_t(baud >> 16), uint8_t(baud >> 24)};
    send_frame(BaudRate, rate, sizeof(rate));
    if (!wait_frame(f, kTimeoutMs) || f.type != Status) return false;
    if (f.content[0] != StatusOk) {
        set_error(f.content[0] == StatusBadBaud ? "baud rate refused" : "baud rate error");
        return false;
    }
    uart_wait_tx_done(g_port, pdMS_TO_TICKS(50));
    uart_set_baudrate(g_port, baud);
    vTaskDelay(pdMS_TO_TICKS(kBaudDeadTimeMs + 2));
    uart_flush_input(g_port);

    send_control(StartRpc);
    if (!wait_frame(f, kControlAckMs) || f.type != Status || f.content[0] != StatusOk) {
        set_error("StartRpc refused");
        return false;
    }
    return true;
}

// ----------------------------------------------------------- RPC session --

enum Pending : uint8_t { PendNone, PendData, PendHeartbeat, PendStop, PendStart };

// Runs while the link is up. Returns the reason the link went down.
const char* run_link() {
    Pending pending = PendNone;
    uint32_t pending_since = 0;
    uint8_t rx[256];
    uint8_t chunk[kMaxData];
    Frame f;
    char restart_reason[24] = "";

    for (;;) {
        // ---- receive
        int n = uart_read_bytes(g_port, rx, 1, 1);
        if (n == 1) {
            int more = uart_read_bytes(g_port, rx + 1, sizeof(rx) - 1, 0);
            if (more > 0) n += more;
        }
        for (int i = 0; i < n; i++) {
            Parser::Result r = g_parser.feed(rx[i], f);
            if (r == Parser::Error) {
                STAT_INC(checksum_errors);
                return "bad frame";
            }
            if (r != Parser::Complete) continue;
            g_last_rx = millis();
            STAT_INC(frames_rx);
            switch (f.type) {
                case Data:
                    send_status(StatusOk);  // confirm first: the Flipper waits for it
                    portENTER_CRITICAL(&g_mux);
                    g_stats.rpc_bytes_rx += f.size;
                    portEXIT_CRITICAL(&g_mux);
                    if (g_rpc) g_assembler.push(f.content, f.size);  // else: old session, drop
                    break;
                case Status:
                    if (pending == PendNone || pending == PendHeartbeat) break;  // stray: ignore
                    if (f.content[0] != StatusOk) {
                        STAT_INC(nacks);
                        return "frame refused";
                    }
                    if (pending == PendStop) {
                        send_control(StartRpc);
                        pending = PendStart;
                        pending_since = millis();
                        continue;
                    }
                    if (pending == PendStart) {
                        g_assembler.reset();
                        g_rpc = true;
                        emit_status(restart_reason);
                    }
                    pending = PendNone;
                    break;
                case Heartbeat:
                    if (pending == PendHeartbeat) pending = PendNone;
                    break;
                default:
                    return "unexpected frame";
            }
        }

        uint32_t now = millis();
        if (g_parser.busy() && now - g_parser.started() > kPartialFrameMs) {
            STAT_INC(rx_timeouts);
            return "partial frame";
        }
        if (now - g_last_rx > kLinkLostMs) {
            STAT_INC(rx_timeouts);
            return "link lost";
        }
        if (pending != PendNone) {
            uint32_t limit = (pending == PendStop || pending == PendStart) ? kControlAckMs : kTimeoutMs;
            if (now - pending_since > limit) {
                STAT_INC(ack_timeouts);
                return "ack timeout";
            }
            continue;
        }

        // ---- nothing in flight: restart request, data, or heartbeat
        if (g_relink) return "baud change";
        if (g_restart) {
            portENTER_CRITICAL(&g_mux);
            g_restart = false;
            strlcpy(restart_reason, g_restart_reason, sizeof(restart_reason));
            portEXIT_CRITICAL(&g_mux);
            if (g_rpc) {
                g_rpc = false;
                emit_status(restart_reason);
            }
            drain_tx();
            send_control(StopRpc);
            pending = PendStop;
            pending_since = now;
            continue;
        }
        if (g_rpc) {
            size_t k = xStreamBufferReceive(g_tx, chunk, sizeof(chunk), 0);
            if (k) {
                send_frame(Data, chunk, k);
                portENTER_CRITICAL(&g_mux);
                g_stats.rpc_bytes_tx += k;
                portEXIT_CRITICAL(&g_mux);
                pending = PendData;
                pending_since = now;
                continue;
            }
        }
        if (now - g_last_tx >= kHeartbeatIdleMs) {
            send_frame(Heartbeat, nullptr, 0);
            pending = PendHeartbeat;
            pending_since = now;
        }
    }
}

void link_task(void*) {
    uint32_t failures = 0;
    for (;;) {
        uint32_t baud = g_baud;
        g_relink = false;
        if (!handshake(baud)) {
            STAT_INC(handshake_failures);
            failures++;
            // Back off while nothing answers (e.g. Expansion disabled, or an app owns the UART).
            vTaskDelay(pdMS_TO_TICKS(failures < 20 ? 300 : 2000));
            continue;
        }
        failures = 0;
        STAT_INC(handshakes);
        portENTER_CRITICAL(&g_mux);
        g_stats.baud = baud;
        g_restart = false;  // a fresh session needs no restart
        portEXIT_CRITICAL(&g_mux);
        drain_tx();
        g_assembler.reset();
        g_flipper = true;
        g_rpc = true;
        emit_status("connected");

        const char* reason = run_link();

        STAT_INC(link_drops);
        set_error(reason);
        g_flipper = false;
        g_rpc = false;
        portENTER_CRITICAL(&g_mux);
        g_stats.baud = 0;
        portEXIT_CRITICAL(&g_mux);
        emit_status(reason);
        drain_tx();
        g_parser.reset();
        // Stay silent longer than Tto so the Flipper drops its side too, then reconnect.
        vTaskDelay(pdMS_TO_TICKS(kTimeoutMs + 100));
    }
}

}  // namespace

void begin(int uart_num, int tx_pin, int rx_pin, uint32_t baud) {
    g_port = static_cast<uart_port_t>(uart_num);
    g_baud = baud;
    g_stats.requested_baud = baud;
    // The transmit buffer lives in PSRAM: a file upload arrives much faster over Wi-Fi than the UART
    // drains it. The web app keeps below the free space (tx_free(), "txfree" message).
    static StaticStreamBuffer_t tx_struct;
    auto* tx_storage = static_cast<uint8_t*>(heap_caps_malloc(kTxBufferSize + 1, MALLOC_CAP_SPIRAM));
    g_tx = tx_storage ? xStreamBufferCreateStatic(kTxBufferSize, 1, tx_storage, &tx_struct)
                      : xStreamBufferCreate(16 * 1024, 1);
    g_events = xRingbufferCreate(kEventBufferSize, RINGBUF_TYPE_NOSPLIT);

    uart_config_t cfg = {};
    cfg.baud_rate = kHandshakeBaud;
    cfg.data_bits = UART_DATA_8_BITS;
    cfg.parity = UART_PARITY_DISABLE;
    cfg.stop_bits = UART_STOP_BITS_1;
    cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
    cfg.source_clk = UART_SCLK_APB;
    uart_driver_install(g_port, 4096, 0, 0, nullptr, 0);
    uart_param_config(g_port, &cfg);
    uart_set_pin(g_port, tx_pin, rx_pin, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
    uart_set_rx_timeout(g_port, 2);

    xTaskCreate(link_task, "expansion", 6144, nullptr, configMAX_PRIORITIES - 3, nullptr);
}

bool flipper_up() { return g_flipper; }
bool rpc_up() { return g_rpc; }

size_t tx_free() { return g_tx ? xStreamBufferSpacesAvailable(g_tx) : 0; }

size_t tx_size() { return g_tx ? xStreamBufferSpacesAvailable(g_tx) + xStreamBufferBytesAvailable(g_tx) : 0; }

bool write(const uint8_t* data, size_t size) {
    if (!g_rpc) return false;
    if (xStreamBufferSpacesAvailable(g_tx) < size) {
        STAT_INC(tx_overflows);
        return false;
    }
    return xStreamBufferSend(g_tx, data, size, 0) == size;
}

void restart_rpc(const char* reason) {
    portENTER_CRITICAL(&g_mux);
    strlcpy(g_restart_reason, reason, sizeof(g_restart_reason));
    g_restart = true;
    portEXIT_CRITICAL(&g_mux);
}

void set_baud(uint32_t baud) {
    g_baud = baud;
    portENTER_CRITICAL(&g_mux);
    g_stats.requested_baud = baud;
    portEXIT_CRITICAL(&g_mux);
    g_relink = true;
}

const uint8_t* next_event(EventType* type, size_t* size) {
    size_t n = 0;
    auto* item = static_cast<const uint8_t*>(xRingbufferReceive(g_events, &n, 0));
    if (!item) return nullptr;
    *type = static_cast<EventType>(item[0]);
    *size = n - 1;
    return item + 1;
}

void release(const uint8_t* event) { vRingbufferReturnItem(g_events, const_cast<uint8_t*>(event - 1)); }

Stats stats() {
    Stats s;
    portENTER_CRITICAL(&g_mux);
    s = g_stats;
    portEXIT_CRITICAL(&g_mux);
    return s;
}

}  // namespace expansion
