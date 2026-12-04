#include "setup_screen.h"

#include <ctype.h>
#include <string.h>

namespace setup_screen {
namespace {

constexpr int kWidth = 128, kHeight = 64;

// 5x7 glyphs, one byte per row, bit 4 = leftmost column.
constexpr char kChars[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.:/";
constexpr uint8_t kGlyphs[][7] = {
    {0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E},  // 0
    {0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E},  // 1
    {0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F},  // 2
    {0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E},  // 3
    {0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02},  // 4
    {0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E},  // 5
    {0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E},  // 6
    {0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08},  // 7
    {0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E},  // 8
    {0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C},  // 9
    {0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11},  // A
    {0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E},  // B
    {0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E},  // C
    {0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C},  // D
    {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F},  // E
    {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10},  // F
    {0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F},  // G
    {0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11},  // H
    {0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E},  // I
    {0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C},  // J
    {0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11},  // K
    {0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F},  // L
    {0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11},  // M
    {0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11},  // N
    {0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E},  // O
    {0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10},  // P
    {0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D},  // Q
    {0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11},  // R
    {0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E},  // S
    {0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04},  // T
    {0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E},  // U
    {0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04},  // V
    {0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0A},  // W
    {0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11},  // X
    {0x11, 0x11, 0x11, 0x0A, 0x04, 0x04, 0x04},  // Y
    {0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F},  // Z
    {0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00},  // -
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C},  // .
    {0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00},  // :
    {0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10},  // /
};

// The virtual display takes XBM: rows of 16 bytes, bit 0 = leftmost pixel, 1 = black. (This is not the
// page layout of the screen stream frames.)
void set_pixel(uint8_t* frame, int x, int y) {
    if (x >= 0 && x < kWidth && y >= 0 && y < kHeight) frame[y * (kWidth / 8) + (x >> 3)] |= 1 << (x & 7);
}

// Draws centered text with integer scale. Characters advance by 6 * scale pixels.
void text(uint8_t* frame, int y, const char* s, int scale) {
    int width = (int)strlen(s) * 6 * scale - scale;
    int x = (kWidth - width) / 2;
    for (; *s; s++, x += 6 * scale) {
        const char* p = strchr(kChars, toupper((unsigned char)*s));
        if (!p || !*s) continue;  // space or no glyph
        const uint8_t* g = kGlyphs[p - kChars];
        for (int row = 0; row < 7; row++) {
            for (int col = 0; col < 5; col++) {
                if (!(g[row] & (0x10 >> col))) continue;
                for (int dy = 0; dy < scale; dy++) {
                    for (int dx = 0; dx < scale; dx++) set_pixel(frame, x + col * scale + dx, y + row * scale + dy);
                }
            }
        }
    }
}

uint8_t* varint(uint8_t* p, uint32_t v) {
    while (v >= 0x80) {
        *p++ = (v & 0x7F) | 0x80;
        v >>= 7;
    }
    *p++ = v;
    return p;
}

}  // namespace

size_t build(uint8_t* out, const char* ssid, const char* password, const char* url) {
    uint8_t frame[kWidth * kHeight / 8] = {};
    text(frame, 0, "WI-FI SETUP", 1);
    for (int x = 0; x < kWidth; x++) set_pixel(frame, x, 9);
    text(frame, 12, ssid, 1);
    text(frame, 22, "PASSWORD", 1);
    text(frame, 32, password, 2);
    text(frame, 54, url, 1);

    // Main { command_id = 1, gui_start_virtual_display_request (26) { first_frame (1) { data (1) },
    //        send_input (2) = true } }
    // send_input matters: without it the full-screen view port swallows every key and the Flipper
    // looks frozen. With it, keys come back to us as input events (see is_input_event).
    constexpr uint32_t kScreenFrame = 1 + 2 + sizeof(frame);  // tag, len(1024), data
    constexpr uint32_t kRequest = 1 + 2 + kScreenFrame + 2;
    constexpr uint32_t kMain = 2 + 2 + 2 + kRequest;  // command_id field, tag 26 (2 bytes), len
    uint8_t* p = varint(out, kMain);
    *p++ = 0x08;  // command_id
    *p++ = 0x01;
    *p++ = 0xD2;  // field 26, wire type 2
    *p++ = 0x01;
    p = varint(p, kRequest);
    *p++ = 0x0A;  // first_frame
    p = varint(p, kScreenFrame);
    *p++ = 0x0A;  // data
    p = varint(p, sizeof(frame));
    memcpy(p, frame, sizeof(frame));
    p += sizeof(frame);
    *p++ = 0x10;  // send_input
    *p++ = 0x01;
    return p - out;
}

bool is_input_event(const uint8_t* msg, size_t size) {
    const uint8_t* p = msg;
    const uint8_t* end = msg + size;
    auto read_varint = [&](uint32_t& v) {
        v = 0;
        for (int shift = 0; p < end && shift < 35; shift += 7) {
            uint8_t b = *p++;
            v |= (uint32_t)(b & 0x7F) << shift;
            if (!(b & 0x80)) return true;
        }
        return false;
    };
    uint32_t len, key, v;
    if (!read_varint(len) || len > (uint32_t)(end - p)) return false;
    end = p + len;
    while (p < end) {
        if (!read_varint(key)) return false;
        if ((key & 7) == 0) {
            if (!read_varint(v)) return false;
        } else if ((key & 7) == 2) {
            if ((key >> 3) == 23) return true;  // gui_send_input_event_request
            if (!read_varint(v) || v > (uint32_t)(end - p)) return false;
            p += v;
        } else {
            return false;
        }
    }
    return false;
}

}  // namespace setup_screen
