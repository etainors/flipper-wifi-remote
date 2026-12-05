// Registry of the Wi-Fi tools. Each tool lives in its own file; this table names them for the API.

#include "jobs.h"
#include "tools.h"

namespace recon {

// radio-test: waits, optionally off the network. Checks the leave/rejoin path end to end.
namespace {

int test_leaves(const JsonDocument& p, String&) { return p["offline"] | false ? param_int(p, "seconds", 10, 1, 60) : 0; }

void test_run(Ctx& ctx) {
    int seconds = param_int(ctx.params, "seconds", 10, 1, 60);
    uint32_t start = millis();
    for (int i = 0; i < seconds * 10; i++) {
        if (!sleep_checked(ctx, 100)) break;
        ctx.progress = (uint8_t)((i + 1) * 10 / seconds);
    }
    ctx.result["waited_ms"] = millis() - start;
    ctx.result["offline"] = !ctx.on_network;
}

const JobType kJobs[] = {
    {"radio-test", test_run, test_leaves, 70},
    {"scan", scan_run, scan_leaves, 60},
    {"ping", ping_run, ping_leaves, 60},
    {"arp", arp_run, arp_leaves, 120},
    {"ports", ports_run, ports_leaves, 3600},
    {"names", names_run, names_leaves, 90},
    {"dns", dns_run, dns_leaves, 30},
    {"trace", trace_run, trace_leaves, 120},
    {"check", check_run, check_leaves, 60},
    {"monitor", monitor_run, monitor_leaves, 130},
    {"fox", fox_run, fox_leaves, 310},
    {"csi", csi_run, csi_leaves, 130},
    {"ftm", ftm_run, ftm_leaves, 40},
    {"mac", mac_run, mac_leaves, 20},
};

}  // namespace

const JobType* find_job(const char* name) {
    for (const auto& j : kJobs) {
        if (!strcmp(j.name, name)) return &j;
    }
    return nullptr;
}

void list_jobs(JsonArray out) {
    for (const auto& j : kJobs) out.add(j.name);
}

int param_int(const JsonDocument& p, const char* key, int def, int lo, int hi) {
    JsonVariantConst v = p[key];
    int n = v.is<int>() ? v.as<int>() : def;
    return n < lo ? lo : n > hi ? hi : n;
}

bool sleep_checked(Ctx& ctx, uint32_t ms) {
    uint32_t start = millis();
    while (millis() - start < ms) {
        if (ctx.should_stop()) return false;
        delay(ms - (millis() - start) < 20 ? ms - (millis() - start) : 20);
    }
    return !ctx.should_stop();
}

}  // namespace recon
