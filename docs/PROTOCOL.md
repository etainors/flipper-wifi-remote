# Protocol / 通訊協定

This document pins the Flipper RPC definitions used by the project and specifies the WebSocket protocol
between the web app and a backend (desktop bridge or Wi-Fi board).

本文件鎖定本專案使用的 Flipper RPC 定義版本，並規定網頁與後端（桌面橋接程式或 Wi-Fi 板）之間的 WebSocket 協定。

## 1. Flipper RPC version / Flipper RPC 版本

| Item / 項目 | Value / 值 |
|---|---|
| Target Flipper firmware / 目標 Flipper 韌體 | official `1.5.1` (API 88.2) / 官方 `1.5.1`（API 88.2） |
| `flipperzero-protobuf` | tag `0.25`, commit `1c84fa48919cbb71d1cc65236fc0ee36740e24c6` |
| Source of the pin / 版本依據 | submodule `assets/protobuf` of `flipperzero-firmware` at tag `1.5.1` / `flipperzero-firmware` 在 `1.5.1` 標籤時的子模組 `assets/protobuf` |

The web app does not use generated code. `web/js/proto.js` contains a hand-written schema that copies only
the field numbers listed below from that commit. When the target firmware changes, compare the new
submodule commit with this table and update both.

網頁不使用自動產生的程式碼。`web/js/proto.js` 內含手寫的 schema，只從上述 commit 抄錄下表列出的欄位編號。
目標韌體改版時，把新的子模組 commit 與本表比對，兩邊一起更新。

Transport framing on the wire: each `PB.Main` is prefixed by its length as a varint (protobuf
length-delimited stream). Over USB the session starts after the CLI command `start_rpc_session\r`.

傳輸格式：每個 `PB.Main` 前面加上 varint 長度（protobuf length-delimited 串流）。USB 上要先送 CLI 指令
`start_rpc_session\r` 才進入 RPC 工作階段。

### 1.1 Fields used / 使用的欄位

Phase column: the phase in which the web app starts using the field (see [ROADMAP.md](ROADMAP.md)).

「階段」欄：網頁從哪個階段開始使用該欄位（見 [ROADMAP.md](ROADMAP.md)）。

**`PB.Main`**

| # | Field / 欄位 | Type / 型別 | Phase / 階段 |
|---|---|---|---|
| 1 | `command_id` | uint32 | 1 |
| 2 | `command_status` | enum `PB.CommandStatus` | 1 |
| 3 | `has_next` | bool | 1 |
| 4 | `empty` | `PB.Empty` | 1 |
| 19 | `stop_session` | `PB.StopSession` | 1 (bridge only / 僅橋接程式) |
| 5 / 6 | `system_ping_request` / `_response` | `PB_System.Ping*` | 1 |
| 31 | `system_reboot_request` | `PB_System.RebootRequest` | 1 |
| 32 / 33 | `system_device_info_request` / `_response` | `PB_System.DeviceInfo*` | 1 |
| 39 / 40 | `system_protobuf_version_request` / `_response` | `PB_System.ProtobufVersion*` | 1 |
| 24 / 25 | `storage_stat_request` / `_response` | `PB_Storage.Stat*` | 1 |
| 7 / 8 | `storage_list_request` / `_response` | `PB_Storage.List*` | 1 |
| 9 / 10 | `storage_read_request` / `_response` | `PB_Storage.Read*` | 1 |
| 11 | `storage_write_request` | `PB_Storage.WriteRequest` | 1 |
| 12 | `storage_delete_request` | `PB_Storage.DeleteRequest` | 2 |
| 13 | `storage_mkdir_request` | `PB_Storage.MkdirRequest` | 2 |
| 14 / 15 | `storage_md5sum_request` / `_response` | `PB_Storage.Md5sum*` | later / 之後 |
| 20 | `gui_start_screen_stream_request` | `PB_Gui.StartScreenStreamRequest` | 1 |
| 21 | `gui_stop_screen_stream_request` | `PB_Gui.StopScreenStreamRequest` | 1 |
| 22 | `gui_screen_frame` | `PB_Gui.ScreenFrame` | 1 |
| 23 | `gui_send_input_event_request` | `PB_Gui.SendInputEventRequest` | 1 |
| 16 | `app_start_request` | `PB_App.StartRequest` | 2 |
| 17 / 18 | `app_lock_status_request` / `_response` | `PB_App.LockStatus*` | 2 |
| 47 | `app_exit_request` | `PB_App.AppExitRequest` | 2 |
| 58 | `app_state_response` | `PB_App.AppStateResponse` | 2 |
| 65 | `app_data_exchange_request` | `PB_App.DataExchangeRequest` | 2 (both directions / 雙向) |
| 66 | `desktop_is_locked_request` | `PB_Desktop.IsLockedRequest` | 2 |
| 67 | `desktop_unlock_request` | `PB_Desktop.UnlockRequest` | 2 |
| 68 / 69 | `desktop_status_subscribe_request` / `_unsubscribe_request` | `PB_Desktop.Status(Un)SubscribeRequest` | extra / 加值 |
| 70 | `desktop_status` | `PB_Desktop.Status` (pushed with command id 0 / 以 command id 0 主動推送) | extra / 加值 |

**Sub-messages / 子訊息**

| Message / 訊息 | Fields / 欄位 |
|---|---|
| `PB_System.PingRequest`, `PingResponse` | 1 `data` bytes (max 1024) |
| `PB_System.RebootRequest` | 1 `mode` enum: `OS`=0, `DFU`=1, `UPDATE`=2 |
| `PB_System.DeviceInfoResponse` | 1 `key` string, 2 `value` string (one pair per part, `has_next`) |
| `PB_System.ProtobufVersionResponse` | 1 `major` uint32, 2 `minor` uint32 |
| `PB_Storage.File` | 1 `type` enum (`FILE`=0, `DIR`=1), 2 `name` string, 3 `size` uint32, 4 `data` bytes (max 512), 5 `md5sum` string |
| `PB_Storage.StatRequest`, `ListRequest`, `ReadRequest`, `DeleteRequest`, `MkdirRequest`, `Md5sumRequest` | 1 `path` string (max 255); `ListRequest` 2 `include_md5` bool, 3 `filter_max_size` uint32; `DeleteRequest` 2 `recursive` bool |
| `PB_Storage.StatResponse`, `ReadResponse` | 1 `file` File |
| `PB_Storage.ListResponse` | 1 `file` repeated File (max 8 per part) |
| `PB_Storage.WriteRequest` | 1 `path` string, 2 `file` File |
| `PB_Storage.Md5sumResponse` | 1 `md5sum` string |
| `PB_Gui.ScreenFrame` | 1 `data` bytes (1024), 2 `orientation` enum |
| `PB_Gui.SendInputEventRequest` | 1 `key` enum (`UP`=0, `DOWN`=1, `RIGHT`=2, `LEFT`=3, `OK`=4, `BACK`=5), 2 `type` enum (`PRESS`=0, `RELEASE`=1, `SHORT`=2, `LONG`=3, `REPEAT`=4) |
| `PB_App.StartRequest` | 1 `name` string, 2 `args` string (max 512 each) |
| `PB_App.LockStatusResponse` | 1 `locked` bool |
| `PB_App.AppStateResponse` | 1 `state` enum: `APP_CLOSED`=0, `APP_STARTED`=1 |
| `PB_App.DataExchangeRequest` | 1 `data` bytes |
| `PB_Desktop.Status` | 1 `locked` bool (`false` is the proto3 default, so an unlock arrives as an empty message / `false` 是 proto3 預設值，所以解鎖通知是空訊息) |

**Keypad lock / 按鍵鎖.** `desktop_is_locked_request` answers `OK` when the desktop is locked and `ERROR`
when it is not. After `desktop_status_subscribe_request` the Flipper pushes `desktop_status` on every lock
and unlock (measured: 80–220 ms after the locking key, about 100 ms after an unlock). The subscription
belongs to the RPC session, so the web app subscribes again whenever a new session starts.
`desktop_unlock_request` unlocks without asking for a PIN. Without it, Back pressed three times within
about a second unlocks too, as on the device.

`desktop_is_locked_request` 在鎖定時回 `OK`、未鎖定時回 `ERROR`。送出 `desktop_status_subscribe_request`
後，每次上鎖與解鎖 Flipper 都會主動推送 `desktop_status`（實測：上鎖按鍵後 80–220 ms、解鎖後約 100 ms）。
訂閱跟著 RPC 工作階段，所以每次新工作階段開始時網頁都會重新訂閱。`desktop_unlock_request` 直接解鎖、不問
PIN；沒有這個指令時，跟實機一樣在約一秒內按三次 Back 也能解鎖。

**`PB.CommandStatus`** values are copied in full into `proto.js` so that error names can be shown.

**`PB.CommandStatus`** 的所有值都完整抄進 `proto.js`，以便顯示錯誤名稱。

### 1.2 Behaviour notes / 行為備註

- Responses carry the request's `command_id`. Screen frames are unsolicited and use `command_id` 0.
  / 回應帶有請求的 `command_id`。畫面 frame 是主動送出的，`command_id` 為 0。
- Multi-part responses (list, read, device info) set `has_next = true` on every part except the last.
  / 多段回應（列目錄、讀檔、裝置資訊）除最後一段外都設 `has_next = true`。
- Multi-part requests (storage write) reuse one `command_id`; the Flipper answers once, after the last part.
  No other request may be sent in between (`ERROR_CONTINUOUS_COMMAND_INTERRUPTED`).
  / 多段請求（寫檔）共用同一個 `command_id`，Flipper 在最後一段之後才回應一次。期間不可插入其他請求。
- proto3 omits zero values: `command_status` OK (0) and `command_id` 0 are usually absent.
  / proto3 會省略零值：`command_status` 為 OK（0）、`command_id` 為 0 時通常不出現。
- A screen frame is 128×64, 8 pages × 128 column bytes, least significant bit = top pixel, bit 1 = black.
  The Flipper only sends a frame when the screen changes.
  / 畫面為 128×64，8 頁 × 128 個直行位元組，最低位元是最上面的像素，位元 1 為黑點。只有畫面變化時才送出。

## 2. WebSocket protocol / WebSocket 協定

One WebSocket per browser session, at path `/ws` on the backend's HTTP port. A client that wants to join
as a viewer (§2.2, roles) may add `?role=viewer` (`/ws?role=viewer`); backends with a login read the same
wish from `auth` instead.

每個瀏覽器工作階段一條 WebSocket，路徑為後端 HTTP 埠上的 `/ws`。想以觀看者身分加入的用戶端（§2.2「角色」）
可以加上 `?role=viewer`（`/ws?role=viewer`）；需要登入的後端則改從 `auth` 讀取這個意願。

### 2.1 Binary messages / 二進位訊息

Binary messages carry the raw RPC byte stream in both directions (length-delimited `PB.Main`, exactly as on
the serial line). **Message boundaries are not guaranteed:** one WebSocket message may hold part of an RPC
message or several of them. The web app keeps a receive buffer and splits by the varint length.

二進位訊息在雙向承載原始 RPC 位元組流（以長度標示的 `PB.Main`，和序列埠上完全相同）。**不保證訊息邊界：**
一則 WebSocket 訊息可能只有半個 RPC 訊息，也可能包含好幾個。網頁自行維護接收緩衝區，依 varint 長度切分。

The receive buffer must be cleared whenever a `status` message reports a new RPC session
(`"rpc": true` after `"rpc": false` or after reconnecting).

每當 `status` 訊息回報新的 RPC 工作階段（`"rpc": false` 之後的 `"rpc": true`，或重新連線後）時，必須清空接收緩衝區。

### 2.2 Text messages (JSON control channel) / 文字訊息（JSON 控制通道）

Every text message is one JSON object with a `type` field. Unknown types must be ignored by both sides,
except that a backend answers an unknown request carrying an `id` with an `error`.

每則文字訊息是一個帶有 `type` 欄位的 JSON 物件。雙方都要忽略不認識的類型；但後端收到帶 `id` 的未知請求時，
要回覆 `error`。

Requests that expect an answer carry a client-chosen integer `id`; the answer repeats it.

需要回覆的請求帶有用戶端自選的整數 `id`，回覆時原樣帶回。

#### `hello` (backend → web) / `hello`（後端 → 網頁）

Sent first, right after the WebSocket opens.

WebSocket 開啟後第一則訊息。

```json
{
  "type": "hello",
  "backend": "usb-bridge",
  "version": "0.2.0",
  "protobuf": "0.25",
  "caps": { "cli": "native", "auth": "none", "ota": false }
}
```

| Field / 欄位 | Values / 值 |
|---|---|
| `backend` | `"usb-bridge"` or `"wifi-board"` |
| `version` | Backend version (semver). / 後端版本。 |
| `protobuf` | Pinned `flipperzero-protobuf` tag the backend was tested with. / 後端測試時使用的 protobuf 標籤。 |
| `caps.cli` | `"native"`: backend runs CLI lines itself (§`cli`). `"helper"`: the web app must use the helper FAP. `"none"`: no CLI. / `"native"` 後端自己執行 CLI；`"helper"` 網頁要透過輔助 App；`"none"` 沒有 CLI。 |
| `caps.auth` | `"none"` or `"password"`. With `"password"`, nothing but `auth` is accepted until login succeeds. / 為 `"password"` 時，登入成功前只接受 `auth`。 |
| `caps.ota` | `true` when the backend takes updates over the network (§2.4, `ota` messages). / 後端是否支援網路更新（§2.4、`ota` 訊息）。 |
| `caps.board_led` | Optional (Wi-Fi board): `true` when the board's own RGB LED can be read and set with `/api/led` (§2.4). / 選填（Wi-Fi 板）：可用 `/api/led` 讀寫板子本身的 RGB LED（§2.4）。 |
| `caps.tx_window` | Optional (Wi-Fi board): size in bytes of the backend's transmit buffer toward the Flipper. When present, the web app sends requests larger than 4 KB in 4 KB slices and asks `txfree` before each slice that may not fit. / 選填（Wi-Fi 板）：後端送往 Flipper 的傳送緩衝大小。有此欄位時，網頁把超過 4 KB 的請求切成 4 KB，可能放不下前先用 `txfree` 詢問。 |

#### `status` (backend → web) / `status`（後端 → 網頁）

Sent after `hello` and on every change.

在 `hello` 之後以及每次狀態改變時送出。

```json
{ "type": "status", "flipper": true, "rpc": true, "name": "Flipper", "role": "controller" }
```

| Field / 欄位 | Meaning / 意義 |
|---|---|
| `flipper` | The backend has a working link to the Flipper. / 後端與 Flipper 的連線正常。 |
| `rpc` | An RPC session is open and binary messages are forwarded. While `false`, the backend drops binary messages from the web app. / RPC 工作階段已開啟且會轉送二進位訊息。為 `false` 時後端丟棄網頁送來的二進位訊息。 |
| `name` | Optional: device name if the backend knows it. / 可選：後端已知的裝置名稱。 |
| `reason` | Optional: human-readable cause of a change (e.g. `"taken over"`, `"promoted"`, `"control"`, `"cli"`, `"port closed"`). / 可選：狀態改變原因。 |
| `role` | `"controller"` or `"viewer"`: this client's role (see Roles below). Sent once the client is attached (on the Wi-Fi board: logged in). Absent from older backends. / `"controller"` 或 `"viewer"`：這個用戶端的角色（見下方「角色」）。用戶端接上後（Wi-Fi 板則是登入後）才帶。舊版後端沒有此欄位。 |

The backend may restart the RPC session at any time (e.g. for `cli`, or after the Flipper reboots). It
reports this with `"rpc": false` followed by `"rpc": true`. A new session has no screen stream, so the web
app restarts it after every `"rpc": true`. Pending requests from the old session are lost and must fail.

後端隨時可能重開 RPC 工作階段（例如執行 `cli`，或 Flipper 重開機後），會先回報 `"rpc": false` 再回報 `"rpc": true`。
新的工作階段沒有畫面串流，所以網頁每次收到 `"rpc": true` 都要重新啟動串流。舊工作階段尚未完成的請求會遺失，必須視為失敗。

#### Roles: controller and viewers / 角色：控制者與觀看者

Only one client controls the Flipper at a time. Every other attached client is a **viewer**.

- **Controller:** its binary messages reach the Flipper; it receives everything the Flipper sends.
- **Viewer:** receives the same RPC bytes and `status` messages as the controller (at least the screen
  frames: a backend whose link to a viewer is slow may drop whole RPC messages for that viewer, never part
  of one, and never slows the controller down). Its binary messages are dropped. Any request with an `id`
  other than `control` is answered with `error` `"viewer"`. A viewer cannot start the screen stream; it sees
  the frames of the stream the controller started. Controllers that want to be watched start one.
- **Taking over:** a new client takes control when it attaches (on the Wi-Fi board: when it logs in), unless
  it asked to join as a viewer while someone else is in control. The previous controller is **demoted**,
  not closed: it gets `status` with `"reason": "taken over"`, `"role": "viewer"`. The new controller gets
  `status` with `"role": "controller"`. Both report `"rpc": false`, because the backend then restarts the
  RPC session for the new controller (reason `"reset"`, sent to everyone); a client therefore never sends
  into the old session.
- **Taking control back:** a viewer sends `control` (below). The same takeover follows.
- **The controller leaves:** the backend promotes the viewer that became a viewer most recently: it gets
  `status` with `"reason": "promoted"`, `"role": "controller"`, `"rpc": false`, and then the session restart
  (reason `"client left"`). The promoted client starts its own screen stream after `"rpc": true`, like any
  controller. With no viewer left, the restart still happens so the next controller starts clean.
- **Reconnecting:** a client that was a viewer when its connection dropped reconnects as a viewer
  (`?role=viewer`, or `"role": "viewer"` in `auth`), so that it does not take control from the current
  controller by accident. If nobody is in control at that moment it becomes the controller right away.
- An older client that does not know roles and stops on `"taken over"` with `"rpc": false` keeps working: it
  simply stays idle as a viewer.

Why automatic promotion (instead of a button): after the controller leaves, the session restart stops the
screen stream, and only a controller may start a new one. Without promotion every viewer, including one
that feeds a TV, would freeze until someone pressed a button. Promoting the most recent viewer hands the
Flipper back to the client that had it before the takeover, which is the common case (a script that
borrowed the Flipper finishes). Viewers that joined as viewers are promoted too when they are the most
recent: being the controller costs nothing when nobody presses a key.

---

同時只有一個用戶端控制 Flipper，其他已接上的用戶端都是**觀看者**。

- **控制者：**送出的二進位訊息會送到 Flipper，並收到 Flipper 送出的所有內容。
- **觀看者：**收到和控制者相同的 RPC 位元組與 `status` 訊息（至少有畫面 frame：後端送往某個觀看者的連線太慢時，
  可能替該觀看者丟掉整則 RPC 訊息，但不會只丟半則，也不會因此拖慢控制者）。觀看者送出的二進位訊息一律丟棄；
  除了 `control` 之外，任何帶 `id` 的請求都回 `error` `"viewer"`。觀看者不能啟動畫面串流，看到的是控制者啟動的串流；
  希望被觀看的控制者要自己啟動串流。
- **接手：**新用戶端接上時（Wi-Fi 板則是登入時）取得控制權，除非它要求以觀看者身分加入且已有其他控制者。
  原本的控制者會被**降級**而不是被關閉：收到 `"reason": "taken over"`、`"role": "viewer"` 的 `status`；新控制者收到
  `"role": "controller"` 的 `status`。兩者都回報 `"rpc": false`，因為後端接著會替新控制者重開 RPC 工作階段
  （reason 為 `"reset"`，送給所有人），所以用戶端不會把請求送進舊的工作階段。
- **取回控制權：**觀看者送出 `control`（見下方），之後的流程同接手。
- **控制者離開：**後端把最近才成為觀看者的那一個升為控制者：它收到 `"reason": "promoted"`、`"role": "controller"`、
  `"rpc": false` 的 `status`，接著是工作階段重開（reason 為 `"client left"`）。被升級的用戶端和任何控制者一樣，
  在 `"rpc": true` 之後自己啟動畫面串流。沒有觀看者時仍會重開工作階段，讓下一個控制者從乾淨狀態開始。
- **重新連線：**斷線時是觀看者的用戶端，會以觀看者身分重新連線（`?role=viewer`，或在 `auth` 帶 `"role": "viewer"`），
  以免不小心搶走目前控制者的控制權；如果當下沒有控制者，它會立刻成為控制者。
- 不認識角色、收到 `"taken over"` 且 `"rpc": false` 就停止的舊版用戶端仍然可用：只是以觀看者身分閒置。

為什麼選擇自動升級（而不是按鈕）：控制者離開後，工作階段重開會停止畫面串流，而只有控制者能啟動新的串流。
沒有自動升級的話，所有觀看者（包括投放到電視的那一個）都會停格，直到有人按下按鈕。把最近的觀看者升級，
等於把 Flipper 還給接手前持有它的用戶端，這也是最常見的情況（借用 Flipper 的腳本執行完畢）。以觀看者身分加入的
用戶端若是最近的一個也會被升級：沒人按鍵時，當控制者沒有任何代價。

#### `control` (web → backend → web) / `control`（網頁 → 後端 → 網頁）

A viewer asks for control. The answer comes first, then the takeover described above (the old controller
becomes a viewer). Sent by the controller, it is answered `ok` and changes nothing.

觀看者要求控制權。先收到回覆，接著是上述的接手流程（原控制者變成觀看者）。由控制者送出時回覆 `ok`、不做任何改變。

```json
{ "type": "control", "id": 3 }
{ "type": "control", "id": 3, "ok": true }
```

#### `auth` (web → backend) / `auth`（網頁 → 後端）

Only when `caps.auth` is `"password"` (Wi-Fi board). The web app normally gets a token from
`POST /api/login` (§2.4) and sends it here; sending the password directly also works and returns a new token.

只在 `caps.auth` 為 `"password"` 時使用（Wi-Fi 板）。網頁通常先用 `POST /api/login`（§2.4）取得 token
再送到這裡；直接送密碼也可以，會回傳新的 token。

```json
{ "type": "auth", "id": 1, "token": "0123…(32 hex)" }
{ "type": "auth", "id": 1, "token": "0123…(32 hex)", "role": "viewer" }
{ "type": "auth", "id": 1, "password": "..." }
{ "type": "auth", "id": 1, "ok": true, "token": "..." }
{ "type": "auth", "id": 1, "ok": false, "error": "bad token" }
{ "type": "auth", "id": 1, "ok": false, "error": "too many attempts", "retry": 4 }
```

- Until `auth` succeeds the backend sends only `hello` and answers, drops binary messages, and answers any
  other request with `error` `"auth required"`. A socket that has not logged in after 15 s is closed.
- On success the client becomes the controller (taking over any other, see Roles) and receives `status`.
  With `"role": "viewer"` it joins as a viewer instead, unless nobody is in control. Only logged-in clients
  can be viewers.
- On failure the web app opens the login page. It does not retry with the same token.
- `POST /api/logout` with a token sends every client logged in with it (controller or viewer) `status` with
  reason `"logged out"` and closes it; the client must not reconnect on its own.
- Tokens are 32 hex characters, kept in RAM only (a reboot logs everyone out), at most 4 at a time (the
  least recently used is dropped), and expire after 12 h without use. Changing the admin password drops all.

---

- `auth` 成功前，後端只送 `hello` 與回覆，丟棄二進位訊息，其他請求一律回 `error` `"auth required"`。
  15 秒內沒有登入的連線會被關閉。
- 成功後該用戶端成為控制者（會接手其他控制者，見「角色」），並收到 `status`。帶 `"role": "viewer"` 時改以觀看者身分加入，
  除非當下沒有控制者。只有已登入的用戶端可以當觀看者。
- 失敗時網頁會開啟登入頁，不會用同一個 token 重試。
- 用某個 token 呼叫 `POST /api/logout` 時，所有用這個 token 登入的用戶端（控制者或觀看者）都會收到 reason 為
  `"logged out"` 的 `status` 並被關閉；用戶端不可自動重連。
- token 為 32 個十六進位字元，只存在 RAM（重開機後全部登出），最多同時 4 個（最久沒用的會被擠掉），
  12 小時沒使用就失效。變更管理密碼會讓所有 token 失效。

#### `txfree` (web → backend → web) / `txfree`（網頁 → 後端 → 網頁）

Only when `caps.tx_window` is set. Asks for the free space in the transmit buffer; binary data beyond it
would be dropped. / 只在有 `caps.tx_window` 時使用。詢問傳送緩衝剩餘空間；超過的二進位資料會被丟棄。

```json
{ "type": "txfree", "id": 7 }
{ "type": "txfree", "id": 7, "free": 126976 }
```

#### `cli` (web → backend → web) / `cli`（網頁 → 後端 → 網頁）

Only when `caps.cli` is `"native"`. Runs one command line on the Flipper's text CLI. With `"helper"` or
`"none"` the backend answers `cli` with `error` `"native cli disabled"`; the web app then uses the helper FAP
(§3). The USB bridge reports `"helper"` when started with `--cli helper`, to test the Wi-Fi board's path.

只在 `caps.cli` 為 `"native"` 時使用。在 Flipper 的文字 CLI 執行一行指令。為 `"helper"` 或 `"none"` 時，
後端對 `cli` 回覆 `error` `"native cli disabled"`，網頁改用輔助 App（§3）。USB 橋接程式以 `--cli helper`
啟動時會回報 `"helper"`，用來測試 Wi-Fi 板的路徑。

```json
{ "type": "cli", "id": 7, "line": "info power", "timeout": 10 }
{ "type": "cli", "id": 7, "ok": true, "output": "..." }
{ "type": "cli", "id": 7, "ok": false, "error": "timeout", "output": "partial output" }
```

| Field / 欄位 | Meaning / 意義 |
|---|---|
| `line` | One line, no CR/LF, at most 512 characters. / 單行、不含 CR/LF、最多 512 字元。 |
| `timeout` | Optional, seconds, default 10, max 60. On timeout the backend sends Ctrl-C and returns what it has. / 可選，秒，預設 10、上限 60。逾時時後端送出 Ctrl-C，並回傳已收到的輸出。 |
| `output` | Text between the echoed command and the next prompt, with CR removed. / 回顯指令與下一個提示字元之間的文字，已移除 CR。 |

Sequence on the USB bridge: `status rpc:false` → stop RPC session → run the line → start RPC session →
`status rpc:true` → `cli` answer. The web app must not have RPC requests in flight when it sends `cli`.
Commands that never return to the prompt by themselves (interactive tools) end by the timeout.

USB 橋接程式的順序：`status rpc:false` → 結束 RPC 工作階段 → 執行指令 → 重新開始 RPC 工作階段 →
`status rpc:true` → `cli` 回覆。網頁送出 `cli` 時不可有尚未完成的 RPC 請求。不會自己回到提示字元的指令（互動工具）以逾時結束。

#### `ota` (backend → web, Wi-Fi board only) / `ota`（後端 → 網頁，僅 Wi-Fi 板）

Uploads use HTTP, not the WebSocket (§2.4: `POST /api/ota/firmware`, `POST /api/ota/assets`). While one runs,
every logged-in WebSocket (controller and viewers) gets its progress and result:

上傳走 HTTP 而非 WebSocket（§2.4：`POST /api/ota/firmware`、`POST /api/ota/assets`）。上傳進行中，所有已登入的
WebSocket（控制者與觀看者）都會收到進度與結果：

```json
{ "type": "ota", "target": "firmware", "state": "writing", "done": 393216, "total": 896192 }
{ "type": "ota", "target": "firmware", "state": "verifying", "done": 896192, "total": 896192 }
{ "type": "ota", "target": "firmware", "state": "ok", "reboot": true }
{ "type": "ota", "target": "assets", "state": "error", "error": "sha256 mismatch" }
```

| Field / 欄位 | Meaning / 意義 |
|---|---|
| `target` | `"firmware"` or `"assets"`. |
| `state` | `"writing"` (at the start and about every 64 KB), `"verifying"`, `"ok"`, `"error"`. / 開始時與約每 64 KB 一次的 `"writing"`、`"verifying"`、`"ok"`、`"error"`。 |
| `reboot` | With `"ok"`: the board restarts into the new firmware in about 1.5 s. / 搭配 `"ok"`：板子約 1.5 秒後重開進新韌體。 |
| `error` | With `"error"`, e.g. `"upload cut off"`, `"sha256 mismatch"`, `"not a flipper-wifi-remote image"`. / 搭配 `"error"`。 |

The uploader itself gets the result as the HTTP answer; the messages are for other open pages.

上傳者本身從 HTTP 回覆取得結果；這些訊息是給其他開著的頁面看的。

#### `error` (backend → web) / `error`（後端 → 網頁）

```json
{ "type": "error", "id": 7, "error": "unknown type" }
```

`id` is present when the error answers a request.

當錯誤是在回覆某個請求時會帶 `id`。

### 2.3 Backend rules / 後端規則

- Backends do not decode RPC content. The only RPC message a backend may build itself is `stop_session`
  (to leave or reset a session), and it may split the incoming serial stream at varint length boundaries
  to forward whole messages.
  / 後端不解碼 RPC 內容。後端唯一可以自己組的 RPC 訊息是 `stop_session`（用來離開或重設工作階段），
  也可以依 varint 長度切分序列埠資料，以完整訊息為單位轉送。
- When the controlling WebSocket closes, the backend promotes the most recent viewer (if any, §2.2 Roles)
  and restarts the RPC session so that the next controller starts clean (no screen stream left running).
  / 控制中的 WebSocket 關閉時，後端把最近的觀看者升為控制者（如果有，見 §2.2「角色」），並重開 RPC 工作階段，
  讓下一個控制者從乾淨狀態開始（不留下執行中的畫面串流）。
- Only the controller's binary messages are written to the Flipper. Everything the Flipper sends goes to the
  controller and to every viewer.
  / 只有控制者的二進位訊息會寫到 Flipper。Flipper 送出的所有內容都會送給控制者與每個觀看者。
- The Wi-Fi board accepts at most 5 WebSockets at a time (logged in or not); more are closed right away.
  / Wi-Fi 板同時最多接受 5 條 WebSocket（含尚未登入的），超過的會立即關閉。
- Exception (Wi-Fi board, setup mode, no controller): to show the setup access point's name and password,
  the firmware builds `gui_start_virtual_display_request` (XBM frame, `send_input` true) and a lone
  `gui_send_input_event_request` Release to keep the backlight on, and recognises the Flipper's input events.
  Any key closes the screen by restarting the RPC session.
  / 例外（Wi-Fi 板設定模式、沒有控制者時）：為了在 Flipper 螢幕顯示設定熱點的名稱與密碼，韌體會自組
  `gui_start_virtual_display_request`（XBM 畫面、`send_input` 為 true），並送出單獨的
  `gui_send_input_event_request` Release 讓背光保持亮著，也會辨識 Flipper 送回的按鍵事件。
  按任何鍵就重開 RPC 工作階段來關閉畫面。

### 2.4 HTTP API (Wi-Fi board) / HTTP API（Wi-Fi 板）

Requests with a body use `application/x-www-form-urlencoded` (uploads: `application/octet-stream`); answers are JSON with `ok` and, on failure,
`error`. "Login" means `Authorization: Bearer <token>`.

有內容的請求使用 `application/x-www-form-urlencoded`（上傳用 `application/octet-stream`）；回覆是 JSON，含 `ok`，失敗時另有 `error`。
「需登入」指帶 `Authorization: Bearer <token>`。

| Request / 請求 | Access / 權限 | Purpose / 用途 |
|---|---|---|
| `GET /api/state` | open / 公開 | `version`, `mode` (`"setup"`/`"normal"`), `configured`, `has_admin`, `hostname`, `port`, `wifi_mode` (`"client"`/`"ap"`), `has_ap_password`, `logged_in`; `ssid` and `ap_ssid` only when logged in or before an admin password exists. / 狀態；`ssid`、`ap_ssid` 只在登入後或尚未設管理密碼時提供。 |
| `POST /api/login` `password` | open, throttled / 公開、有節流 | `{ok, token}`. Wrong password: 401, and further attempts are blocked for 1, 2, 4 … 60 s (429 with `retry`). / 密碼錯誤回 401，之後依序封鎖 1、2、4…60 秒（429，附 `retry`）。 |
| `POST /api/logout` | token | Drops the token and closes its WebSocket. / 讓 token 失效並關閉其 WebSocket。 |
| `GET /api/scan[?refresh=1]` | open in setup mode, else login / 設定模式公開，否則需登入 | `{state: "scanning"}` or `{state: "done", networks: [{ssid, rssi, secure}]}`; poll until done. / 輪詢直到完成。 |
| `POST /api/setup` `wifi_mode`, `ssid`, `wifi_password`, `ap_ssid`, `ap_password`, `admin_password`, `hostname`, `port`, `current_password` | first setup: open; later: login or `current_password` / 首次設定公開；之後需登入或 `current_password` | Saves and reboots. `wifi_mode` is `client` (join `ssid`) or `ap` (open the access point `ap_ssid` with the WPA2 password `ap_password`, 8–63 characters). Empty `wifi_password` with the saved `ssid`, or empty `ap_password`, keeps the saved one; empty `admin_password` keeps the current one (required the first time, 8–64 characters). / 儲存並重開機。`wifi_mode` 為 `client`（連上 `ssid`）或 `ap`（開自己的熱點 `ap_ssid`，WPA2 密碼 `ap_password`，8–63 字元）。`ssid` 不變且 `wifi_password` 空白、或 `ap_password` 空白時沿用；`admin_password` 空白則沿用（首次必填，8–64 字元）。 |
| `POST /api/factory-reset` | login / 需登入 | Erases all settings and reboots into setup mode. / 清除所有設定並重開進設定模式。 |
| `GET /api/info` | login / 需登入 | Link statistics (measurements) and `temperature_c` (chip). / 連線統計（量測用）與晶片溫度 `temperature_c`。 |
| `GET /api/led` | login / 需登入 | Board LED: `{mode: "status"\|"color"\|"neon", status_light, status, color: [r,g,b], period_ms}`. / 板子 LED 狀態。 |
| `POST /api/led` | login / 需登入 | `mode=status` (status light), `mode=color` with `r`, `g`, `b` 0–255, `mode=neon` with `period` (ms) and `phase` (0–1 of the cycle now); `status_light=0\|1` switches the status light (saved). Answers like `GET`. A restart goes back to the status light. / `mode=status`（狀態燈）、`mode=color` 加 `r` `g` `b`、`mode=neon` 加 `period`（毫秒）與 `phase`（此刻在一圈中的位置 0–1）；`status_light=0\|1` 開關狀態燈（會儲存）。回應同 `GET`。重開機回到狀態燈。 |
| `POST /api/baud?value=` | login / 需登入 | Change the Expansion baud rate (measurements). / 變更 Expansion 速率（量測用）。 |
| `GET /api/ota` | login / 需登入 | `{ok, version, running, state, boot, other: {slot, state, version}, rolled_back_from, rollback_possible, assets_size, busy, uptime_ms}`. `state` of a slot: `"valid"`, `"pending"` (new image, not confirmed yet), `"aborted"`/`"invalid"` (rolled back), `"undefined"` (flashed over USB). `other.version` is `null` when the slot holds no image of this firmware. / 槽的狀態：`"valid"`、`"pending"`（新映像尚未確認）、`"aborted"`/`"invalid"`（已 rollback）、`"undefined"`（USB 燒錄）。另一槽沒有本韌體映像時 `other.version` 為 `null`。 |
| `POST /api/ota/firmware` | login / 需登入 | Body: the raw application image (`firmware.bin`), `application/octet-stream`, optional `X-Content-SHA256: <hex>`. Written to the inactive A/B slot, checked, made the boot partition; answer `{ok, slot, version, sha256, reboot: true}`, then the board restarts. 409 while another upload runs or while the running image is still pending. / 內容為原始映像；寫入未執行的 A/B 槽、檢查、設為開機分割區；回覆後板子重開。另一個上傳進行中或執行中的映像尚未確認時回 409。 |
| `POST /api/ota/assets` | login / 需登入 | Body: a LittleFS image exactly the size of the `assets` partition (`littlefs.bin` from `pio run -t buildfs`), optional `X-Content-SHA256`. Replaces the web app files; answer `{ok, sha256, reboot: false}`. / 內容為大小與 `assets` 分割區完全相同的 LittleFS 映像；替換網頁檔案，不重開。 |

Static files (the web app, `login.html`, `setup.html`) are open, so that the login page can load.
/ 靜態檔案（網頁、`login.html`、`setup.html`）公開，登入頁才能載入。

### 2.5 Wi-Fi tools (Wi-Fi board) / Wi-Fi 工具（Wi-Fi 板）

Shown to the web app by `caps.recon` in `hello` (true when switched on). All requests need the login; with the
switch off only `GET /api/recon` and `POST /api/recon/enable` are answered (403 otherwise). Design in
[ARCHITECTURE.md](ARCHITECTURE.md) §11.

由 `hello` 的 `caps.recon` 告知網頁（開啟時為 true）。所有請求都需登入；開關關閉時只回應 `GET /api/recon` 與
`POST /api/recon/enable`（其餘回 403）。設計見 [ARCHITECTURE.md](ARCHITECTURE.md) §11。

| Request / 請求 | Purpose / 用途 |
|---|---|
| `GET /api/recon` | `{enabled, running, radio_busy, psram_free, heap_free, network: {mode, connected, channel, rssi, ip, netmask, gateway, bssid, mac, mac_factory, mac_changed}, temperature_c, log_entries, uptime_ms, tools: [names], jobs: [summary…], last_restart: {reason, log}}` |
| `POST /api/recon/enable` `enabled=0\|1` | Switch (saved). Turning it off stops a running job. / 開關（會儲存）；關閉時停止執行中的工作。 |
| `POST /api/recon/start` `job`, `params` (JSON) | `{ok, id, job, offline_s}`; 400 for bad parameters, 409 while another job runs. `offline_s` > 0: the board leaves its network for that long. / 參數錯誤回 400，另一個工作執行中回 409；`offline_s` > 0 表示板子會離線這麼久。 |
| `GET /api/recon/job?id=` | Summary `{id, job, state, progress, started_ms, elapsed_ms, offline_s, error, blob}` plus `result` once ended. `state`: `running`, `done`, `failed`, `stopped`. 404: unknown id (or the board restarted). / 結束後附 `result`；404 表示 id 不存在（或板子重開過）。 |
| `GET /api/recon/blob?id=` | The job's file (pcap), when its summary has `blob`. / 工作的檔案（pcap）。 |
| `POST /api/recon/stop` | Asks the running job to stop; it keeps what it found. / 要求停止，已找到的結果保留。 |
| `GET /api/recon/log` | Sighting log, CSV `uptime_ms,bssid,ssid,channel,rssi,auth`; header `X-Board-Uptime`. / 目擊紀錄 CSV。 |
| `POST /api/recon/log/clear` | Clears the sighting log. / 清除目擊紀錄。 |
| `GET /api/recon/rssi` | `{interval_ms, uptime_ms, samples: [dBm\|null…]}`, oldest first, 15 minutes. / 板子本身連線的 RSSI，舊到新。 |
| `POST /api/recon/wol` `mac` | Sends a Wake-on-LAN packet to the subnet broadcast address (ports 9 and 7). / 對子網路廣播位址送 Wake-on-LAN。 |

Jobs and their parameters (all optional unless marked) / 工作與參數（未標示者皆可省略）:

| Job / 工作 | Off network / 離線 | Parameters / 參數 | Result / 結果 |
|---|---|---|---|
| `scan` | no / 否 | `passive`, `dwell` (ms), `channel` | `aps: [{bssid, ssid, ch, ch2, rssi, auth, cipher, phy, wps, ftm, country}]` |
| `monitor` | yes, unless `channel` is the home channel / 是（除非在原本頻道） | `seconds` 5–120, `channel` (0 = hop), `dwell` ms, `pcap` (`beacon`, `probe`, `deauth`, `mgmt`, `all`), `track` [MAC…] | `counts`, `per_channel`, `aps` (with `notes`: SAE, hidden, Pwnagotchi, rogue AP?, multi-SSID), `stations` (`bssid`, `probes`), `deauths`, `tracked`, `pwnagotchi` [JSON text], `remote_id` [{mac, rssi, ch, ie (hex)}], `pcap_bytes`; file `capture.pcap` (radiotap, uptime timestamps) |
| `fox` | for a station off its home channel / 追蹤不在原本頻道的裝置時 | `target` (MAC, required), `kind` (`ap`/`station`), `channel`, `seconds` 5–300 | `rssi` [dBm\|null] every `interval_ms`, `best`, `channel`; WebSocket events `{rssi}` |
| `csi` | no / 否 | `seconds` 5–120 | `motion` [per mille\|null], `frames` [count]; events `{motion, frames}` |
| `ftm` | unless on the home channel / 除非在原本頻道 | `bssid`, `channel` (required), `frames`, `rounds` 1–10 | `rounds: [{cm, rtt_ns, rssi, frames} or {error}]`, `avg_cm` |
| `ping` | no / 否 | `ips` [..], `timeout`, `tries` | `hosts: [{ip, rtt}]`, `swept` |
| `arp` | no / 否 | `ips` [..] | `hosts: [{ip, mac}]`, `swept` |
| `ports` | no / 否 | `ip` (required), `ports` (`common`, `all`, `1-1024`, `22,80`), `banners`, `timeout` | `open: [{port, service, banner \| http: {status, server, title} \| tls}]`, `scanned`, `closed`, `filtered`; events `{open}` |
| `names` | no / 否 | `mdns`, `ssdp`, `netbios`, `wait` | `hosts: {ip: {hostname, name, model, manufacturer, services, upnp, server, netbios, workgroup}}` |
| `dns` | no / 否 | `name` (required) | `addresses`, `ms`, `dns_servers` |
| `trace` | no / 否 | `host` (required), `max_hops` | `ip`, `hops: [{ttl, ip, ms: [3]}]`, `reached`; events `{hop, ip}` |
| `check` | no / 否 | `name` (default `example.com`) | `gateway {replies, min, avg, max}`, `dns {ok, ms, ip}`, `tcp {port: 443, ms: [3]}`, `rssi`, `channel` |
| `mac` | yes, about 4 s / 是，約 4 秒 | `action` (`random`/`restore`, required) | `before`, `mac`. The router may hand out a new IP. / 路由器可能配發新 IP。 |
| `radio-test` | when `offline` / `offline` 時 | `seconds`, `offline` | Checks the leave/rejoin path. / 驗證離線與接回流程。 |

WebSocket text messages about jobs (`job_id`, not `id`, so they never match a request) / 關於工作的 WebSocket 文字訊息：

```json
{"type": "recon", "job_id": 7, "job": "monitor", "state": "leaving", "seconds": 20}
{"type": "recon", "job_id": 7, "job": "fox", "state": "event", "rssi": -52}
{"type": "recon", "job_id": 7, "job": "monitor", "state": "done"}
```

`state` is `leaving`, `event` (live data, only while connected), `done`, `failed` or `stopped`.
/ `state` 為 `leaving`、`event`（即時資料，只在連線時送出）、`done`、`failed` 或 `stopped`。

## 3. Helper FAP protocol / 輔助 App 協定

Runs over plain Flipper RPC, so it works the same on every backend. Source: `helper-fap/`; client:
`web/js/helper.js`. Protocol version: `1`.

建立在一般的 Flipper RPC 上，所以在每種後端都一樣。原始碼：`helper-fap/`；用戶端：`web/js/helper.js`。
協定版本：`1`。

### 3.1 Life cycle / 生命週期

1. The web app checks `app_lock_status`. If an app is open, it asks the user to return to the desktop.
2. `app_start_request` with `name` = `/ext/apps/Tools/fwr_helper.fap` and `args` = `RPC`. The firmware
   replaces `RPC` with the session pointer; this is the only way an app gets the RPC context.
   Errors: `ERROR_APP_SYSTEM_LOCKED` = another app is open, `ERROR_INVALID_PARAMETERS` = file missing,
   `ERROR_APP_CANT_START` = other.
3. The helper sends `app_state_response` `APP_STARTED` (`command_id` 0). Requests may be sent after that.
4. The helper exits on `app_exit_request`, when the RPC session closes, on `loader close`, or after 10 s
   without a request, and sends `APP_CLOSED`. The web app exits it 1.5 s after its last request so the
   loader is free for the user.

Started without `RPC` (from the Flipper's menu), it only shows a short dialog and exits.

---

1. 網頁先查 `app_lock_status`。若有 App 開著，請使用者回到主畫面。
2. `app_start_request`，`name` = `/ext/apps/Tools/fwr_helper.fap`，`args` = `RPC`。韌體會把 `RPC` 換成工作階段
   指標，App 只有這樣才拿得到 RPC context。錯誤：`ERROR_APP_SYSTEM_LOCKED` = 有其他 App 開著、
   `ERROR_INVALID_PARAMETERS` = 檔案不存在、`ERROR_APP_CANT_START` = 其他。
3. 輔助 App 送出 `app_state_response` `APP_STARTED`（`command_id` 0），之後才可以送請求。
4. 收到 `app_exit_request`、RPC 工作階段結束、`loader close`，或 10 秒沒有請求時結束，並送出 `APP_CLOSED`。
   網頁在最後一個請求後 1.5 秒讓它結束，把 loader 還給使用者。

不帶 `RPC` 啟動（從 Flipper 選單開啟）時，只顯示一個簡短對話框就結束。

### 3.2 Messages / 訊息

Both directions use `app_data_exchange_request` with UTF-8 text in `data`. Requests from the web app are
answered with an empty OK once accepted; everything from the helper has `command_id` 0. One request at a time.

雙向都用 `app_data_exchange_request`，`data` 為 UTF-8 文字。網頁送的請求被接受後會先收到空的 OK；
輔助 App 送出的訊息 `command_id` 都是 0。一次只處理一個請求。

| Request / 請求 | Meaning / 意義 |
|---|---|
| `ver` | Reply `v1`. / 回覆 `v1`。 |
| `cli <timeout_ms> <line>` | Run one CLI line; timeout clamped to 500–60000 ms. / 執行一行 CLI；逾時限制在 500–60000 ms。 |

Replies start with one kind character / 回覆的第一個字元是種類：

| Kind / 種類 | Meaning / 意義 |
|---|---|
| `o` | Output chunk (≤ 384 bytes; a UTF-8 character may be split across chunks). / 輸出片段（≤ 384 bytes；UTF-8 字元可能被切開）。 |
| `i` | Info, e.g. `fallback` when the helper did the `led`/`vibro` command itself. / 附加資訊，例如 `led`／`vibro` 由輔助 App 自行處理時為 `fallback`。 |
| `e` | End: `ok`, `timeout`, `timeout shell stuck`, `error <message>`. / 結束：`ok`、`timeout`、`timeout shell stuck`、`error <訊息>`。 |
| `v` | Answer to `ver`. / `ver` 的回覆。 |

- Output is what the shell prints between the echoed line and the next prompt, with CR removed.
  / 輸出是 shell 在回顯指令與下一個提示字元之間印出的內容，已移除 CR。
- On timeout the helper sends Ctrl-C and waits up to 3 s for the prompt; if it does not come back, the shell
  is marked broken (`timeout shell stuck`) and the web app restarts the helper.
  / 逾時時送出 Ctrl-C，最多等 3 秒回到提示字元；沒回來就把 shell 標記為損壞（`timeout shell stuck`），網頁會重啟輔助 App。
- `start_rpc_session` is refused (`error`).
  / `start_rpc_session` 會被拒絕（`error`）。
- `led` and `vibro` are refused by the shell while an app is open, which includes the helper. The helper then
  sets the LED (`led r|g|b|bl 0-255`) or the vibration motor (`vibro 0|1`) itself through the notification
  service and adds `i` `fallback`.
  / 有 App 開著時（包括輔助 App 自己），shell 會拒絕 `led` 與 `vibro`。這時輔助 App 透過通知服務自行設定 LED
  （`led r|g|b|bl 0-255`）或震動馬達（`vibro 0|1`），並加上 `i` `fallback`。

