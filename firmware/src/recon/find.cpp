// Finding things: signal strength of one access point or station over time (fox hunt), motion sensing
// from the channel state information (CSI) of the board's own connection, and distance to an access
// point by fine timing measurement (FTM).

#include <WiFi.h>
#include <esp_event.h>
#include <esp_wifi.h>

#include "net_util.h"
#include "tools.h"

namespace recon {
namespace {

constexpr int kMaxSamples = 600;
constexpr uint32_t kSampleMs = 500;

bool fixed_home(int ch) { return ch && station_connected() && ch == home_channel(); }

// ---- station fox hunt: frames from one MAC in monitor mode ----
uint8_t g_target[6];
volatile int32_t g_rssi_sum = 0;
volatile uint32_t g_rssi_n = 0;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

void fox_frame(void* buf, wifi_promiscuous_pkt_type_t type) {
    if (type == WIFI_PKT_MISC) return;
    auto* p = static_cast<wifi_promiscuous_pkt_t*>(buf);
    if (p->rx_ctrl.rx_state || p->rx_ctrl.sig_len < 24 || memcmp(p->payload + 10, g_target, 6)) return;
    portENTER_CRITICAL(&g_mux);
    g_rssi_sum += p->rx_ctrl.rssi;
    g_rssi_n++;
    portEXIT_CRITICAL(&g_mux);
}

// ---- CSI ----
volatile uint32_t g_csi_n = 0;
volatile float g_csi_motion = 0;
uint8_t g_csi_from[6];
float g_prev_amp[64];
bool g_have_prev = false;

void csi_frame(void*, wifi_csi_info_t* info) {
    if (!info || !info->buf || memcmp(info->mac, g_csi_from, 6)) return;
    int n = info->len / 2;
    if (n > 64) n = 64;  // legacy long training field: 64 subcarriers
    float diff = 0, total = 0;
    for (int i = info->first_word_invalid ? 2 : 0; i < n; i++) {
        float amp = abs(info->buf[2 * i]) + abs(info->buf[2 * i + 1]);
        if (g_have_prev) diff += fabsf(amp - g_prev_amp[i]);
        total += amp;
        g_prev_amp[i] = amp;
    }
    if (!g_have_prev) {
        g_have_prev = true;
        return;
    }
    if (total <= 0) return;
    portENTER_CRITICAL(&g_mux);
    g_csi_motion += diff / total;
    g_csi_n++;
    portEXIT_CRITICAL(&g_mux);
}

// ---- FTM ----
SemaphoreHandle_t g_ftm_done = nullptr;
wifi_event_ftm_report_t g_ftm{};
int g_ftm_rssi = 0, g_ftm_entries = 0;

void ftm_event(void*, esp_event_base_t, int32_t, void* data) {
    auto* r = static_cast<wifi_event_ftm_report_t*>(data);
    g_ftm = *r;
    g_ftm_entries = r->ftm_report_num_entries;
    int sum = 0;
    for (int i = 0; i < r->ftm_report_num_entries; i++) sum += r->ftm_report_data[i].rssi;
    g_ftm_rssi = r->ftm_report_num_entries ? sum / r->ftm_report_num_entries : 0;
    free(r->ftm_report_data);
    g_ftm.ftm_report_data = nullptr;
    if (g_ftm_done) xSemaphoreGive(g_ftm_done);
}

int parse_target(const JsonDocument& p, const char* key, uint8_t* mac, String& why) {
    if (!parse_mac(p[key] | "", mac)) {
        why = String(key) + ": enter a MAC address like AA:BB:CC:DD:EE:FF";
        return -1;
    }
    return 0;
}

}  // namespace

// ---- job: fox ----
// params: target (MAC), kind ("ap" | "station"), channel (0 = all; a station needs one), seconds (5..300)

int fox_leaves(const JsonDocument& p, String& why) {
    uint8_t mac[6];
    if (parse_target(p, "target", mac, why) < 0) return -1;
    int ch = p["channel"] | 0;
    if (ch < 0 || ch > 13) {
        why = "channel: 0..13";
        return -1;
    }
    if (strcmp(p["kind"] | "ap", "station")) return 0;  // access points: short scans, stays connected
    if (!ch) {
        why = "channel: a station is followed on one channel (see the Monitor tab)";
        return -1;
    }
    return fixed_home(ch) ? 0 : param_int(p, "seconds", 30, 5, 300);
}

void fox_run(Ctx& ctx) {
    uint8_t mac[6];
    parse_mac(ctx.params["target"] | "", mac);
    bool station = !strcmp(ctx.params["kind"] | "ap", "station");
    int ch = ctx.params["channel"] | 0;
    int seconds = param_int(ctx.params, "seconds", 30, 5, 300);
    JsonArray series = ctx.result["rssi"].to<JsonArray>();
    ctx.result["interval_ms"] = kSampleMs;
    ctx.result["target"] = mac_str(mac);
    ctx.result["kind"] = station ? "station" : "ap";
    uint32_t start = millis(), end = start + seconds * 1000UL;
    int best = -128, n = 0;
    if (station) {
        memcpy(g_target, mac, 6);
        g_rssi_sum = 0, g_rssi_n = 0;
        wifi_promiscuous_filter_t filt = {WIFI_PROMIS_FILTER_MASK_MGMT | WIFI_PROMIS_FILTER_MASK_DATA};
        esp_wifi_set_promiscuous_filter(&filt);
        esp_wifi_set_promiscuous_rx_cb(fox_frame);
        esp_wifi_set_promiscuous(true);
        if (!ctx.on_network) esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    }
    while (!ctx.should_stop() && (int32_t)(end - millis()) > 0 && n < kMaxSamples) {
        uint32_t t0 = millis();
        int rssi = 0;
        if (station) {
            sleep_checked(ctx, kSampleMs);
            portENTER_CRITICAL(&g_mux);
            if (g_rssi_n) rssi = g_rssi_sum / (int32_t)g_rssi_n;
            g_rssi_sum = 0, g_rssi_n = 0;
            portEXIT_CRITICAL(&g_mux);
        } else {
            JsonDocument tmp;
            JsonArray aps = tmp.to<JsonArray>();
            if (scan_aps(aps, false, 120, ch, mac, false) > 0) {
                rssi = aps[0]["rssi"].as<int>();
                if (!ch) ch = aps[0]["ch"].as<int>();  // found: stay on its channel from now on
            }
            int32_t rest = kSampleMs - (int32_t)(millis() - t0);
            if (rest > 0) sleep_checked(ctx, rest);
        }
        if (rssi) {
            series.add(rssi);
            if (rssi > best) best = rssi;
        } else {
            series.add(nullptr);
        }
        n++;
        JsonDocument ev;
        if (rssi) ev["rssi"] = rssi;
        else ev["rssi"] = nullptr;
        ctx.event(ev);
        ctx.progress = (uint8_t)((millis() - start) * 100 / (seconds * 1000UL));
    }
    if (station) {
        esp_wifi_set_promiscuous(false);
        esp_wifi_set_promiscuous_rx_cb(nullptr);
    }
    ctx.result["channel"] = ch;
    if (best > -128) ctx.result["best"] = best;
}

// ---- job: csi ---- params: seconds (5..120). Needs the board connected to an access point.

int csi_leaves(const JsonDocument&, String&) { return 0; }

void csi_run(Ctx& ctx) {
    if (!station_connected()) {
        ctx.error = "motion sensing needs the board connected to an access point";
        return;
    }
    int seconds = param_int(ctx.params, "seconds", 30, 5, 120);
    memcpy(g_csi_from, WiFi.BSSID(), 6);
    g_have_prev = false;
    g_csi_n = 0, g_csi_motion = 0;
    wifi_csi_config_t cfg = {};
    cfg.lltf_en = true;
    cfg.channel_filter_en = true;
    if (esp_wifi_set_csi_config(&cfg) != ESP_OK || esp_wifi_set_csi_rx_cb(csi_frame, nullptr) != ESP_OK ||
        esp_wifi_set_csi(true) != ESP_OK) {
        ctx.error = "CSI is not available";
        return;
    }
    // Replies to pings give a steady stream of frames from the access point to measure.
    Pinger p;
    p.open();
    uint32_t gw = ntohl((uint32_t)WiFi.gatewayIP());
    JsonArray series = ctx.result["motion"].to<JsonArray>();
    JsonArray counts = ctx.result["frames"].to<JsonArray>();
    ctx.result["interval_ms"] = kSampleMs;
    uint32_t start = millis(), end = start + seconds * 1000UL, next = start + kSampleMs;
    uint16_t seq = 0;
    while (!ctx.should_stop() && (int32_t)(end - millis()) > 0) {
        if (p.fd >= 0 && gw) {
            p.send(gw, seq++);
            uint32_t from;
            uint16_t s;
            while (p.receive(0, from, s) >= 0) {
            }
        }
        sleep_checked(ctx, 40);
        if ((int32_t)(millis() - next) < 0) continue;
        next += kSampleMs;
        portENTER_CRITICAL(&g_mux);
        uint32_t n = g_csi_n;
        float m = g_csi_motion;
        g_csi_n = 0, g_csi_motion = 0;
        portEXIT_CRITICAL(&g_mux);
        int score = n ? (int)(m / n * 1000) : -1;  // mean change between frames, per mille
        if (score >= 0) series.add(score);
        else series.add(nullptr);
        counts.add(n);
        JsonDocument ev;
        ev["motion"] = score;
        ev["frames"] = n;
        ctx.event(ev);
        ctx.progress = (uint8_t)((millis() - start) * 100 / (seconds * 1000UL));
    }
    esp_wifi_set_csi(false);
    esp_wifi_set_csi_rx_cb(nullptr, nullptr);
    p.close();
}

// ---- job: ftm ---- params: bssid, channel (1..13), frames (16|24|32|64), rounds (1..10)

int ftm_leaves(const JsonDocument& p, String& why) {
    uint8_t mac[6];
    if (parse_target(p, "bssid", mac, why) < 0) return -1;
    int ch = p["channel"] | 0;
    if (ch < 1 || ch > 13) {
        why = "channel: the access point's channel, 1..13";
        return -1;
    }
    return fixed_home(ch) ? 0 : 2 + 2 * param_int(p, "rounds", 3, 1, 10);
}

void ftm_run(Ctx& ctx) {
    wifi_ftm_initiator_cfg_t cfg = {};
    parse_mac(ctx.params["bssid"] | "", cfg.resp_mac);
    cfg.channel = ctx.params["channel"] | 1;
    int frames = ctx.params["frames"] | 16;
    cfg.frm_count = frames == 24 || frames == 32 || frames == 64 ? frames : 16;
    cfg.burst_period = 2;
    int rounds = param_int(ctx.params, "rounds", 3, 1, 10);
    g_ftm_done = xSemaphoreCreateBinary();
    esp_event_handler_instance_t inst = nullptr;
    esp_event_handler_instance_register(WIFI_EVENT, WIFI_EVENT_FTM_REPORT, ftm_event, nullptr, &inst);
    JsonArray out = ctx.result["rounds"].to<JsonArray>();
    ctx.result["bssid"] = mac_str(cfg.resp_mac);
    int ok = 0;
    uint32_t sum_cm = 0;
    for (int i = 0; i < rounds && !ctx.should_stop(); i++) {
        JsonObject o = out.add<JsonObject>();
        esp_err_t err = esp_wifi_ftm_initiate_session(&cfg);
        if (err != ESP_OK) {
            o["error"] = esp_err_to_name(err);
            break;
        }
        if (xSemaphoreTake(g_ftm_done, pdMS_TO_TICKS(1500)) != pdTRUE) {
            o["error"] = "no answer";
            continue;
        }
        if (g_ftm.status != FTM_STATUS_SUCCESS) {
            static const char* const kWhy[] = {"", "the access point does not support FTM",
                                               "the access point rejected the request", "no response",
                                               "measurement failed"};
            o["error"] = g_ftm.status <= FTM_STATUS_FAIL ? kWhy[g_ftm.status] : "measurement failed";
            if (g_ftm.status == FTM_STATUS_UNSUPPORTED) break;
            continue;
        }
        o["cm"] = g_ftm.dist_est;
        o["rtt_ns"] = g_ftm.rtt_est;
        o["rssi"] = g_ftm_rssi;
        o["frames"] = g_ftm_entries;
        ok++;
        sum_cm += g_ftm.dist_est;
        ctx.progress = (uint8_t)((i + 1) * 100 / rounds);
    }
    esp_event_handler_instance_unregister(WIFI_EVENT, WIFI_EVENT_FTM_REPORT, inst);
    vSemaphoreDelete(g_ftm_done);
    g_ftm_done = nullptr;
    if (ok) ctx.result["avg_cm"] = sum_cm / ok;
}

}  // namespace recon
