#pragma once

// Internal interface between the job runner (recon.cpp) and the individual tools.

#include <Arduino.h>
#include <ArduinoJson.h>

namespace recon {

struct Ctx {
    uint32_t id = 0;
    JsonDocument params;  // from the browser, validated by the job itself
    JsonDocument result;  // filled by the job; sent as "result"
    String error;         // set on failure
    volatile bool stop = false;
    volatile uint8_t progress = 0;  // 0..100
    uint32_t deadline = 0;          // millis(); 0 = none
    bool on_network = true;         // false while the job runs off the network
    uint8_t* blob = nullptr;        // optional binary result (pcap), heap_caps_malloc'ed; freed by the runner
    size_t blob_len = 0;
    const char* blob_type = nullptr;  // MIME type
    const char* blob_name = nullptr;  // download file name

    bool should_stop() const { return stop || (deadline && (int32_t)(millis() - deadline) >= 0); }
    // Live update for the browsers, e.g. {"rssi": -52}. Dropped while off the network.
    void event(JsonDocument& doc);
};

using JobFn = void (*)(Ctx&);
// Seconds the job keeps the board off its network for these parameters; 0 = it stays connected.
// Return a negative number to refuse the parameters (error text in `why`).
using LeavesFn = int (*)(const JsonDocument& params, String& why);

struct JobType {
    const char* name;
    JobFn run;
    LeavesFn leaves;
    uint16_t max_seconds;  // hard limit for the whole job
};

const JobType* find_job(const char* name);
void list_jobs(JsonArray out);

// Helpers for the tools.
int param_int(const JsonDocument& p, const char* key, int def, int lo, int hi);
bool sleep_checked(Ctx& ctx, uint32_t ms);  // false if asked to stop meanwhile

// Station/access point state, filled by recon.cpp.
bool station_connected();
uint8_t home_channel();  // channel of the board's network (station or access point), 0 if unknown
bool own_ap_mode();

}  // namespace recon
