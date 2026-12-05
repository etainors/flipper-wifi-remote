// Monitor mode: listens to 802.11 frames (receive only) and collects access points, stations, probe
// requests, deauthentication/disassociation frames, SAE networks, special devices, tracked MACs and
// Remote ID beacons. Optionally keeps a pcap file (radiotap). EAPOL frames are never stored.
//
// The board leaves its network for the time of the job, except on a fixed channel equal to the home
// channel, where it listens while staying connected.

#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <freertos/queue.h>

#include "../log.h"
#include "tools.h"

namespace recon {
namespace {

constexpr int kSnap = 512;  // bytes of each frame kept (beacons fit; data frames are cut)
constexpr int kQueue = 48;
constexpr int kMaxAps = 160, kMaxSta = 256, kMaxDeauth = 64, kMaxProbes = 6, kMaxTrack = 8, kMaxRid = 16;

struct Frame {
    int64_t us;
    int8_t rssi;
    uint8_t ch;
    uint16_t len;  // without FCS
    uint16_t cap;  // bytes in data
    uint8_t data[kSnap];
};

struct Ap {
    uint8_t bssid[6];
    char ssid[33];
    char ssid2[33];  // a second, different name from the same BSSID
    uint8_t names;   // distinct names seen (up to 9)
    uint8_t ch;
    int8_t rssi;
    uint16_t beacons;
    uint8_t auth;  // 0 open, 1 WEP, 2 WPA, 3 WPA2, 4 WPA2/WPA3, 5 WPA3, 6 enterprise
    bool sae, pwn, pineapple, hidden;
};

struct Sta {
    uint8_t mac[6];
    uint8_t bssid[6];
    bool has_bssid;
    int8_t rssi;
    uint8_t ch;
    uint16_t frames;
    uint8_t nprobes;
    char probes[kMaxProbes][33];
};

struct Deauth {
    uint8_t src[6], dst[6];
    uint16_t reason;
    uint16_t count;
    bool disassoc;
    uint8_t ch;
};

struct Track {
    uint8_t mac[6];
    int8_t rssi, best;
    uint8_t ch;
    uint32_t frames, last_ms;
};

struct State {
    QueueHandle_t q;
    StaticQueue_t qbuf;
    uint8_t* qmem;
    volatile uint32_t dropped;
    uint32_t total, mgmt, data, ctrl, beacon, probe_req, probe_resp, deauth, disassoc, auth, assoc, eapol;
    uint32_t per_ch[14];
    Ap* aps;
    int naps;
    Sta* sta;
    int nsta;
    Deauth* de;
    int nde;
    Track track[kMaxTrack];
    int ntrack;
    String pwn[4];
    int npwn;
    struct Rid {
        uint8_t mac[6];
        int8_t rssi;
        uint8_t ch;
        uint8_t len;
        uint8_t ie[255];
    } * rid;
    int nrid;
    // pcap
    uint8_t* pcap;
    size_t pcap_len, pcap_cap;
    uint8_t pcap_kind;  // 0 none, 1 beacon, 2 probe, 3 deauth, 4 mgmt, 5 all
    bool pcap_full;
};

State* g = nullptr;

void on_frame(void* buf, wifi_promiscuous_pkt_type_t type) {
    if (!g || type == WIFI_PKT_MISC) return;
    auto* p = static_cast<wifi_promiscuous_pkt_t*>(buf);
    if (p->rx_ctrl.rx_state) return;  // received with errors
    int len = p->rx_ctrl.sig_len - 4;  // drop the FCS
    if (len < 10) return;
    static Frame f;  // only this callback (Wi-Fi task) uses it; the queue copies it
    f.us = esp_timer_get_time();
    f.rssi = p->rx_ctrl.rssi;
    f.ch = p->rx_ctrl.channel;
    f.len = len;
    f.cap = len < kSnap ? len : kSnap;
    memcpy(f.data, p->payload, f.cap);
    if (xQueueSend(g->q, &f, 0) != pdTRUE) g->dropped++;
}

bool same(const uint8_t* a, const uint8_t* b) { return !memcmp(a, b, 6); }
bool multicast(const uint8_t* m) { return m[0] & 1; }

Ap* ap_of(const uint8_t* bssid) {
    for (int i = 0; i < g->naps; i++)
        if (same(g->aps[i].bssid, bssid)) return &g->aps[i];
    if (g->naps >= kMaxAps) return nullptr;
    Ap* a = &g->aps[g->naps++];
    memset(a, 0, sizeof(*a));
    memcpy(a->bssid, bssid, 6);
    return a;
}

Sta* sta_of(const uint8_t* mac) {
    if (multicast(mac)) return nullptr;
    for (int i = 0; i < g->nsta; i++)
        if (same(g->sta[i].mac, mac)) return &g->sta[i];
    if (g->nsta >= kMaxSta) return nullptr;
    Sta* s = &g->sta[g->nsta++];
    memset(s, 0, sizeof(*s));
    memcpy(s->mac, mac, 6);
    return s;
}

void track_hit(const uint8_t* mac, const Frame& f) {
    for (int i = 0; i < g->ntrack; i++) {
        Track& t = g->track[i];
        if (!same(t.mac, mac)) continue;
        t.rssi = f.rssi;
        if (!t.frames || f.rssi > t.best) t.best = f.rssi;
        t.ch = f.ch;
        t.frames++;
        t.last_ms = millis();
    }
}

// Security from the capability field and the RSN / WPA elements.
void parse_ies(Ap* a, const uint8_t* ie, int n, uint16_t cap_info, const Frame& f, const uint8_t* src) {
    bool rsn = false, wpa = false, psk = false, sae = false, eap = false;
    String pwn;
    int count = 0;
    while (n >= 2) {
        uint8_t id = ie[0], l = ie[1];
        if (l + 2 > n) break;
        const uint8_t* d = ie + 2;
        count++;
        if (id == 0 && a) {  // SSID
            char name[33] = {0};
            int k = l > 32 ? 32 : l;
            memcpy(name, d, k);
            bool blank = true;
            for (int i = 0; i < k; i++) blank &= name[i] == 0;
            if (!k || blank) {
                a->hidden = true;
            } else if (!a->ssid[0]) {
                strcpy(a->ssid, name);
                a->names = 1;
            } else if (strcmp(a->ssid, name) && strcmp(a->ssid2, name)) {
                if (!a->ssid2[0]) strcpy(a->ssid2, name);
                if (a->names < 9) a->names++;
            }
        } else if (id == 48 && l >= 8) {  // RSN
            rsn = true;
            int o = 2 + 4;  // version, group cipher
            if (o + 2 <= l) {
                int pc = d[o] | d[o + 1] << 8;
                o += 2 + pc * 4;
            }
            if (o + 2 <= l) {
                int ac = d[o] | d[o + 1] << 8;
                o += 2;
                for (int i = 0; i < ac && o + 4 <= l; i++, o += 4) {
                    if (d[o] != 0x00 || d[o + 1] != 0x0F || d[o + 2] != 0xAC) continue;
                    uint8_t t = d[o + 3];
                    if (t == 2 || t == 6) psk = true;
                    else if (t == 8 || t == 24) sae = true;
                    else if (t == 1 || t == 5 || t == 3 || t == 12) eap = true;
                }
            }
        } else if (id == 221 && l >= 4) {
            if (d[0] == 0x00 && d[1] == 0x50 && d[2] == 0xF2 && d[3] == 1) wpa = true;
            // ASTM F3411 Remote ID (Wi-Fi beacon): OUI FA:0B:BC, type 0x0D
            if (d[0] == 0xFA && d[1] == 0x0B && d[2] == 0xBC && d[3] == 0x0D && g->rid) {
                State::Rid* r = nullptr;
                for (int i = 0; i < g->nrid; i++)
                    if (same(g->rid[i].mac, src)) r = &g->rid[i];
                if (!r && g->nrid < kMaxRid) r = &g->rid[g->nrid++];
                if (r) {
                    memcpy(r->mac, src, 6);
                    r->rssi = f.rssi;
                    r->ch = f.ch;
                    r->len = l;
                    memcpy(r->ie, d, l);
                }
            }
        } else if (id == 222 && same(src, (const uint8_t*)"\xde\xad\xbe\xef\xde\xad")) {
            // Pwnagotchi beacons carry JSON in elements 222
            if (a) a->pwn = true;
            if (pwn.length() < 600)
                for (int i = 0; i < l; i++) pwn += (char)d[i];
        }
        ie += l + 2;
        n -= l + 2;
    }
    if (pwn.length()) {
        bool known = false;
        for (int i = 0; i < g->npwn; i++) known |= g->pwn[i] == pwn;
        if (!known && g->npwn < 4) g->pwn[g->npwn++] = pwn;
    }
    if (!a) return;
    if (rsn) a->auth = eap ? 6 : sae && psk ? 4 : sae ? 5 : 3;
    else if (wpa) a->auth = 2;
    else if (cap_info & 0x10) a->auth = 1;
    else a->auth = 0;
    a->sae = sae;
    // Heuristics for rogue access point kits: Hak5 prefix, or an open network whose beacon carries
    // only a bare capability field and a handful of elements.
    if ((src[0] == 0x00 && src[1] == 0x13 && src[2] == 0x37) || (cap_info == 0x0001 && count <= 4 && !rsn && !wpa))
        a->pineapple = true;
}

void pcap_add(const Frame& f) {
    if (!g->pcap || g->pcap_full) return;
    size_t need = 16 + 13 + f.cap;
    if (g->pcap_len + need > g->pcap_cap) {
        g->pcap_full = true;
        return;
    }
    uint8_t* o = g->pcap + g->pcap_len;
    uint32_t hdr[4] = {(uint32_t)(f.us / 1000000), (uint32_t)(f.us % 1000000), (uint32_t)(13 + f.cap),
                       (uint32_t)(13 + f.len)};
    memcpy(o, hdr, 16);
    o += 16;
    // radiotap: version, pad, length 13, present = channel (bit 3) + antenna signal dBm (bit 5)
    uint16_t freq = f.ch == 14 ? 2484 : 2407 + 5 * f.ch;
    uint8_t rt[13] = {0, 0, 13, 0, 0x28, 0, 0, 0, (uint8_t)freq, (uint8_t)(freq >> 8), 0x80, 0x00, (uint8_t)f.rssi};
    memcpy(o, rt, 13);
    memcpy(o + 13, f.data, f.cap);
    g->pcap_len += need;
}

void handle(const Frame& f) {
    const uint8_t* d = f.data;
    uint8_t fc0 = d[0], fc1 = d[1];
    uint8_t ftype = (fc0 >> 2) & 3, sub = fc0 >> 4;
    g->total++;
    if (f.ch >= 1 && f.ch <= 13) g->per_ch[f.ch]++;
    if (ftype == 1) {  // control: no addresses worth keeping
        g->ctrl++;
        if (g->pcap_kind == 5) pcap_add(f);
        return;
    }
    if (f.cap < 24) return;
    const uint8_t *a1 = d + 4, *a2 = d + 10, *a3 = d + 16;
    track_hit(a2, f);
    if (ftype == 0) {
        g->mgmt++;
        bool keep = g->pcap_kind >= 4;
        uint16_t cap_info = 0;
        switch (sub) {
            case 8:  // beacon
            case 5:  // probe response
                if (sub == 8) g->beacon++;
                else g->probe_resp++;
                keep |= (g->pcap_kind == 1 && sub == 8);
                if (f.cap >= 36) {
                    cap_info = d[34] | d[35] << 8;
                    Ap* a = ap_of(a3);
                    if (a) {
                        a->rssi = f.rssi;
                        if (sub == 8) {
                            a->beacons++;
                            a->ch = f.ch;
                        }
                    }
                    parse_ies(a, d + 36, f.cap - 36, cap_info, f, a2);
                    if (a && !a->ch) a->ch = f.ch;
                }
                break;
            case 4: {  // probe request
                g->probe_req++;
                keep |= g->pcap_kind == 2;
                Sta* s = sta_of(a2);
                if (s) {
                    s->rssi = f.rssi;
                    s->ch = f.ch;
                    s->frames++;
                    if (f.cap >= 26 && d[24] == 0 && d[25] > 0 && d[25] <= 32 && 26 + d[25] <= f.cap) {
                        char name[33] = {0};
                        memcpy(name, d + 26, d[25]);
                        bool known = false;
                        for (int i = 0; i < s->nprobes; i++) known |= !strcmp(s->probes[i], name);
                        if (!known && s->nprobes < kMaxProbes) strcpy(s->probes[s->nprobes++], name);
                    }
                }
                break;
            }
            case 12:  // deauthentication
            case 10: {  // disassociation
                bool dis = sub == 10;
                if (dis) g->disassoc++;
                else g->deauth++;
                keep |= g->pcap_kind == 3;
                uint16_t reason = f.cap >= 26 ? (d[24] | d[25] << 8) : 0;
                Deauth* e = nullptr;
                for (int i = 0; i < g->nde; i++) {
                    Deauth& x = g->de[i];
                    if (same(x.src, a2) && same(x.dst, a1) && x.reason == reason && x.disassoc == dis) e = &x;
                }
                if (!e && g->nde < kMaxDeauth) {
                    e = &g->de[g->nde++];
                    memset(e, 0, sizeof(*e));
                    memcpy(e->src, a2, 6);
                    memcpy(e->dst, a1, 6);
                    e->reason = reason;
                    e->disassoc = dis;
                    e->ch = f.ch;
                }
                if (e) e->count++;
                break;
            }
            case 11:  // authentication
                g->auth++;
                break;
            case 0:
            case 2:  // (re)association request
                g->assoc++;
                if (Sta* s = sta_of(a2)) {
                    memcpy(s->bssid, a1, 6);
                    s->has_bssid = true;
                    s->rssi = f.rssi;
                    s->ch = f.ch;
                    s->frames++;
                }
                break;
        }
        if (keep) pcap_add(f);
        return;
    }
    // data frames
    g->data++;
    bool to_ds = fc1 & 1, from_ds = fc1 & 2, prot = fc1 & 0x40;
    int hdr = 24 + (to_ds && from_ds ? 6 : 0) + ((sub & 8) ? 2 : 0);
    if (!prot && f.cap >= hdr + 8 && d[hdr] == 0xAA && d[hdr + 1] == 0xAA && d[hdr + 6] == 0x88 &&
        d[hdr + 7] == 0x8E) {
        g->eapol++;  // key handshake: counted, never stored
        return;
    }
    if (to_ds != from_ds) {
        const uint8_t* sta = to_ds ? a2 : a1;
        const uint8_t* bssid = to_ds ? a1 : a2;
        if (Sta* s = sta_of(sta)) {
            memcpy(s->bssid, bssid, 6);
            s->has_bssid = true;
            if (to_ds) s->rssi = f.rssi;
            s->ch = f.ch;
            s->frames++;
        }
    }
    if (g->pcap_kind == 5) pcap_add(f);
}

const char* kAuth[] = {"open", "WEP", "WPA", "WPA2", "WPA2/WPA3", "WPA3", "WPA2-EAP"};
const uint8_t kAuthMode[] = {WIFI_AUTH_OPEN,      WIFI_AUTH_WEP,      WIFI_AUTH_WPA_PSK,   WIFI_AUTH_WPA2_PSK,
                             WIFI_AUTH_WPA2_WPA3_PSK, WIFI_AUTH_WPA3_PSK, WIFI_AUTH_WPA2_ENTERPRISE};

void report(Ctx& ctx) {
    JsonObject r = ctx.result.as<JsonObject>();
    JsonObject c = r["counts"].to<JsonObject>();
    c["total"] = g->total, c["mgmt"] = g->mgmt, c["data"] = g->data, c["ctrl"] = g->ctrl;
    c["beacon"] = g->beacon, c["probe_req"] = g->probe_req, c["probe_resp"] = g->probe_resp;
    c["deauth"] = g->deauth, c["disassoc"] = g->disassoc, c["auth"] = g->auth, c["assoc"] = g->assoc;
    c["eapol_skipped"] = g->eapol, c["dropped"] = g->dropped;
    JsonArray pc = r["per_channel"].to<JsonArray>();
    for (int i = 1; i <= 13; i++) pc.add(g->per_ch[i]);
    JsonArray aps = r["aps"].to<JsonArray>();
    for (int i = 0; i < g->naps; i++) {
        Ap& a = g->aps[i];
        JsonObject o = aps.add<JsonObject>();
        o["bssid"] = mac_str(a.bssid);
        o["ssid"] = a.ssid;
        o["ch"] = a.ch;
        o["rssi"] = a.rssi;
        o["auth"] = kAuth[a.auth];
        o["beacons"] = a.beacons;
        JsonArray notes = o["notes"].to<JsonArray>();
        if (a.sae) notes.add("SAE");
        if (a.hidden) notes.add("hidden");
        if (a.pwn) notes.add("Pwnagotchi");
        if (a.pineapple) notes.add("rogue AP?");
        if (a.names > 1) {
            notes.add("multi-SSID");
            o["ssid2"] = a.ssid2;
            o["names"] = a.names;
        }
        log_sighting(a.bssid, a.ssid, strlen(a.ssid), a.rssi, a.ch, kAuthMode[a.auth]);
    }
    JsonArray st = r["stations"].to<JsonArray>();
    for (int i = 0; i < g->nsta; i++) {
        Sta& s = g->sta[i];
        JsonObject o = st.add<JsonObject>();
        o["mac"] = mac_str(s.mac);
        if (s.has_bssid) o["bssid"] = mac_str(s.bssid);
        o["rssi"] = s.rssi;
        o["ch"] = s.ch;
        o["frames"] = s.frames;
        if (s.nprobes) {
            JsonArray p = o["probes"].to<JsonArray>();
            for (int k = 0; k < s.nprobes; k++) p.add(s.probes[k]);
        }
    }
    JsonArray de = r["deauths"].to<JsonArray>();
    for (int i = 0; i < g->nde; i++) {
        Deauth& e = g->de[i];
        JsonObject o = de.add<JsonObject>();
        o["src"] = mac_str(e.src);
        o["dst"] = mac_str(e.dst);
        o["reason"] = e.reason;
        o["count"] = e.count;
        o["kind"] = e.disassoc ? "disassoc" : "deauth";
        o["ch"] = e.ch;
    }
    if (g->ntrack) {
        JsonArray t = r["tracked"].to<JsonArray>();
        for (int i = 0; i < g->ntrack; i++) {
            JsonObject o = t.add<JsonObject>();
            o["mac"] = mac_str(g->track[i].mac);
            o["frames"] = g->track[i].frames;
            if (g->track[i].frames) {
                o["rssi"] = g->track[i].rssi;
                o["best"] = g->track[i].best;
                o["ch"] = g->track[i].ch;
                o["ago_ms"] = millis() - g->track[i].last_ms;
            }
        }
    }
    if (g->npwn) {
        JsonArray p = r["pwnagotchi"].to<JsonArray>();
        for (int i = 0; i < g->npwn; i++) p.add(g->pwn[i]);
    }
    if (g->nrid) {
        JsonArray rid = r["remote_id"].to<JsonArray>();
        static const char hex[] = "0123456789abcdef";
        for (int i = 0; i < g->nrid; i++) {
            JsonObject o = rid.add<JsonObject>();
            o["mac"] = mac_str(g->rid[i].mac);
            o["rssi"] = g->rid[i].rssi;
            o["ch"] = g->rid[i].ch;
            String h;
            for (int k = 0; k < g->rid[i].len; k++) h += hex[g->rid[i].ie[k] >> 4], h += hex[g->rid[i].ie[k] & 15];
            o["ie"] = h;
        }
    }
}

bool fixed_home(const JsonDocument& p) {
    int ch = p["channel"] | 0;
    return ch && station_connected() && ch == home_channel();
}

void* ps_calloc(size_t n, size_t size) { return heap_caps_calloc(n, size, MALLOC_CAP_SPIRAM); }

}  // namespace

// ---- job: monitor ----
// params: seconds (5..120), channel (0 = hop 1..13), dwell (ms per channel when hopping, 100..2000),
//         pcap ("" | beacon | probe | deauth | mgmt | all), track (list of MACs, up to 8)

int monitor_leaves(const JsonDocument& p, String& why) {
    int ch = p["channel"] | 0;
    if (ch < 0 || ch > 13) {
        why = "channel: 0 (hop) or 1..13";
        return -1;
    }
    JsonArrayConst t = p["track"];
    for (JsonVariantConst v : t) {
        uint8_t m[6];
        if (!parse_mac(v | "", m)) {
            why = "track: MAC addresses like AA:BB:CC:DD:EE:FF";
            return -1;
        }
    }
    int s = param_int(p, "seconds", 20, 5, 120);
    return fixed_home(p) ? 0 : s;
}

void monitor_run(Ctx& ctx) {
    int seconds = param_int(ctx.params, "seconds", 20, 5, 120);
    int channel = ctx.params["channel"] | 0;
    int dwell = param_int(ctx.params, "dwell", 300, 100, 2000);
    const char* kind = ctx.params["pcap"] | "";
    static const char* kinds[] = {"", "beacon", "probe", "deauth", "mgmt", "all"};

    State* s = new State();
    s->qmem = static_cast<uint8_t*>(heap_caps_malloc(kQueue * sizeof(Frame), MALLOC_CAP_SPIRAM));
    if (s->qmem) s->q = xQueueCreateStatic(kQueue, sizeof(Frame), s->qmem, &s->qbuf);
    s->aps = static_cast<Ap*>(ps_calloc(kMaxAps, sizeof(Ap)));
    s->sta = static_cast<Sta*>(ps_calloc(kMaxSta, sizeof(Sta)));
    s->de = static_cast<Deauth*>(ps_calloc(kMaxDeauth, sizeof(Deauth)));
    s->rid = static_cast<State::Rid*>(ps_calloc(kMaxRid, sizeof(State::Rid)));
    for (int i = 0; i < 6; i++)
        if (!strcmp(kind, kinds[i])) s->pcap_kind = i;
    for (JsonVariantConst v : ctx.params["track"].as<JsonArrayConst>()) {
        if (s->ntrack < kMaxTrack && parse_mac(v | "", s->track[s->ntrack].mac)) s->ntrack++;
    }
    if (s->pcap_kind) {
        size_t avail = heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM);
        // Keep 384 KB for the web server and the result; at most 768 KB per capture.
        constexpr size_t kReserve = 384 * 1024, kMaxPcap = 768 * 1024;
        s->pcap_cap = avail > kReserve + 64 * 1024 ? (avail - kReserve > kMaxPcap ? kMaxPcap : avail - kReserve) : 0;
        if (s->pcap_cap) s->pcap = static_cast<uint8_t*>(heap_caps_malloc(s->pcap_cap, MALLOC_CAP_SPIRAM));
        if (s->pcap) {
            uint32_t gh[6] = {0xa1b2c3d4, 0x00040002, 0, 0, 65535, 127};  // pcap 2.4, radiotap
            memcpy(s->pcap, gh, 24);
            s->pcap_len = 24;
        }
    }
    if (!s->q || !s->aps || !s->sta || !s->de || !s->rid || (s->pcap_kind && !s->pcap)) {
        ctx.error = s->pcap_kind && !s->pcap ? "not enough memory for a capture: download or wait a minute for older captures to be dropped"
                                              : "not enough memory";
    } else {
        g = s;
        bool online = ctx.on_network;
        wifi_promiscuous_filter_t filt = {WIFI_PROMIS_FILTER_MASK_MGMT | WIFI_PROMIS_FILTER_MASK_DATA |
                                          (s->pcap_kind == 5 ? WIFI_PROMIS_FILTER_MASK_CTRL : 0u)};
        esp_wifi_set_promiscuous_filter(&filt);
        esp_wifi_set_promiscuous_rx_cb(on_frame);
        esp_wifi_set_promiscuous(true);
        int ch = channel ? channel : 1;
        if (!online) esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
        uint32_t start = millis(), hop_at = start + dwell, end = start + seconds * 1000UL;
        static Frame f;
        uint32_t handled = 0;
        logf("monitor: listening for %d s, channel %d, pcap %s", seconds, channel, kind);
        while (!ctx.should_stop() && (int32_t)(end - millis()) > 0) {
            if (!channel && !online && (int32_t)(millis() - hop_at) >= 0) {
                ch = ch % 13 + 1;
                esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
                hop_at = millis() + dwell;
            }
            if (xQueueReceive(s->q, &f, pdMS_TO_TICKS(20)) == pdTRUE) {
                handle(f);
                if (++handled % 32 == 0) vTaskDelay(1);  // let lower-priority tasks run in busy air
            }
            ctx.progress = (uint8_t)((millis() - start) * 100 / (seconds * 1000UL));
            if (online && s->ntrack && millis() % 1000 < 25) {  // live RSSI of tracked MACs (fixed channel)
                JsonDocument ev;
                for (int i = 0; i < s->ntrack; i++)
                    if (s->track[i].frames) ev["track"][mac_str(s->track[i].mac)] = s->track[i].rssi;
                if (ev.size()) ctx.event(ev);
            }
        }
        esp_wifi_set_promiscuous(false);
        esp_wifi_set_promiscuous_rx_cb(nullptr);
        while (xQueueReceive(s->q, &f, 0) == pdTRUE) handle(f);
        // The callback is off now; report() still reads the state through g.
        logf("monitor: %lu frames, %d aps, %d stations; reporting", (unsigned long)s->total, s->naps, s->nsta);
        ctx.result["seconds"] = (millis() - start) / 1000.0;
        ctx.result["channel"] = channel;
        ctx.result["stayed_connected"] = online;
        ctx.result["uptime_ms"] = millis();
        report(ctx);
        if (s->pcap && s->pcap_len > 24) {
            void* fit = heap_caps_realloc(s->pcap, s->pcap_len, MALLOC_CAP_SPIRAM);  // give back the rest
            if (fit) s->pcap = static_cast<uint8_t*>(fit);
            ctx.blob = s->pcap;
            ctx.blob_len = s->pcap_len;
            ctx.blob_type = "application/vnd.tcpdump.pcap";
            ctx.blob_name = "capture.pcap";
            ctx.result["pcap_bytes"] = s->pcap_len;
            ctx.result["pcap_full"] = s->pcap_full;
            s->pcap = nullptr;
        }
        g = nullptr;
        logf("monitor: report done (%u bytes free in PSRAM)", (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    }
    if (s->q) vQueueDelete(s->q);
    free(s->qmem);
    free(s->aps);
    free(s->sta);
    free(s->de);
    free(s->rid);
    free(s->pcap);
    delete s;
}

}  // namespace recon
