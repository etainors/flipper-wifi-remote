#pragma once

// Firmware version, reported in the WebSocket hello, /api/state, /api/info and /api/ota.
// A test build that never confirms itself (env devboard-broken) gets a "-broken" suffix.
#ifdef FWR_NEVER_CONFIRM
#define FWR_VERSION "0.6.12"
#else
#define FWR_VERSION "0.6.12"
#endif
