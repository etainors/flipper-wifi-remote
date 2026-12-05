// The board's own Wi-Fi MAC address: a random one, or back to the factory address. Not saved: every
// restart starts with the factory address again.

#include <WiFi.h>
#include <esp_mac.h>
#include <esp_random.h>
#include <esp_wifi.h>

#include "tools.h"

namespace recon {
namespace {

wifi_interface_t own_if() { return own_ap_mode() ? WIFI_IF_AP : WIFI_IF_STA; }

void factory_mac(uint8_t* mac) { esp_read_mac(mac, own_ap_mode() ? ESP_MAC_WIFI_SOFTAP : ESP_MAC_WIFI_STA); }

}  // namespace

void mac_info(JsonObject out) {
    uint8_t now[6], factory[6];
    factory_mac(factory);
    if (esp_wifi_get_mac(own_if(), now) != ESP_OK) memcpy(now, factory, 6);
    out["mac"] = mac_str(now);
    out["mac_factory"] = mac_str(factory);
    out["mac_changed"] = memcmp(now, factory, 6) != 0;
}

// ---- job: mac ---- params: action ("random" | "restore")

int mac_leaves(const JsonDocument& p, String& why) {
    const char* a = p["action"] | "";
    if (strcmp(a, "random") && strcmp(a, "restore")) {
        why = "action: random or restore";
        return -1;
    }
    return 4;  // the address changes only while the interface is off its network
}

void mac_run(Ctx& ctx) {
    uint8_t mac[6], before[6];
    esp_wifi_get_mac(own_if(), before);
    if (!strcmp(ctx.params["action"] | "", "random")) {
        esp_fill_random(mac, 6);
        mac[0] = (mac[0] & 0xFC) | 0x02;  // locally administered, unicast
    } else {
        factory_mac(mac);
    }
    if (own_ap_mode()) esp_wifi_set_mode(WIFI_MODE_AP);  // the access point interface must exist
    esp_err_t err = esp_wifi_set_mac(own_if(), mac);
    if (err != ESP_OK) {
        ctx.error = String("cannot change the address: ") + esp_err_to_name(err);
        return;
    }
    ctx.result["before"] = mac_str(before);
    ctx.result["mac"] = mac_str(mac);
    ctx.result["note"] = "the router may give the board a new IP address; open the page by its name (.local)";
}

}  // namespace recon
