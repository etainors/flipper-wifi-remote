// Login sessions: the admin password is exchanged for a random token, which the web app then sends on
// the WebSocket (`auth` message) and on protected HTTP requests (`Authorization: Bearer <token>`).
// Tokens live in RAM only. A deliberate restart (after an update or a settings change) keeps them in RTC
// memory, which survives a software reset but not a power cycle or a crash; any other reboot logs
// everyone out.
#pragma once

#include <Arduino.h>

namespace auth {

enum LoginResult { LoginOk, LoginBadPassword, LoginThrottled, LoginNoPassword };

// Checks the password and, on success, writes a new 32-character token to `token`. Failed attempts
// block further attempts for a growing time (1 s, 2 s, 4 s ... up to 60 s). retry_s is set when throttled.
LoginResult login(const String& password, String& token, uint32_t& retry_s);

// The same password check and throttling, without creating a session.
LoginResult verify(const String& password, uint32_t& retry_s);

// Returns the session slot (>= 0) for a valid token and refreshes its idle timer, or -1.
int check(const String& token);

// Invalidates a token. Returns its slot, or -1 if it was not valid.
int logout(const String& token);

// Invalidates every token (after the admin password changes).
void logout_all();

// At boot: take over the sessions saved by keep_for_restart(), if this is a software reset.
void begin();

// Right before ESP.restart(): save the sessions so that logged-in clients stay logged in.
void keep_for_restart();

// Token from "Authorization: Bearer <token>".
String bearer(const String& header);

}  // namespace auth
