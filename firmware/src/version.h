#pragma once

// Firmware version, reported in the WebSocket hello, /api/state, /api/info and /api/ota.
// A test build that never confirms itself (env devboard-broken) gets a "-broken" suffix.
#ifdef FWR_NEVER_CONFIRM
#define FWR_VERSION "0.5.2-broken"
#else
#define FWR_VERSION "0.5.2"
#endif
