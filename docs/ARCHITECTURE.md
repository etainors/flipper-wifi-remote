# Architecture / 架構

> Design notes for contributors. For using the project, see the [user guide](GUIDE.md).
>
> 給開發者的設計說明。使用方式請看[使用指南](GUIDE.md)。

## 1. Goals / 目標

- Remote-control a Flipper Zero from a browser while the Wi-Fi board is plugged into its GPIO header and
  **neither device is connected to a computer by USB**.
- Keep almost all feature logic in **one web app**, so new features are added by editing the web app only,
  not the firmware.
- Support two backends with the same web app: the **Wi-Fi board** and a **desktop USB bridge**.
- Update the web app and the firmware over Wi-Fi after the first flash.

---

- Wi-Fi 板插在 Flipper 的 GPIO 上、**兩者都不用 USB 接電腦**時，可以用瀏覽器遙控 Flipper Zero。
- 幾乎所有功能邏輯都放在**同一份網頁**裡，新增功能只改網頁，不改韌體。
- 同一份網頁支援兩種後端：**Wi-Fi 板**與**桌面 USB 橋接程式**。
- 第一次燒錄之後，網頁與韌體都能透過 Wi-Fi 更新。

### Non-goals / 不做的事

- Wireless attacks: no frame injection, deauthentication, fake access points, captive portals or handshake
  capture. The firmware never transmits raw 802.11 frames; the built-in Wi-Fi tools only listen (§11).
- Access from outside the local network (no cloud relay, no port forwarding guidance).

---

- 無線攻擊：不做封包注入、deauth、偽 AP、強制入口網頁或握手擷取。韌體從不發送原始 802.11 封包；內建的 Wi-Fi 工具
  只收不送（§11）。
- 從區網外連入（不做雲端中繼，也不提供連接埠轉發教學）。

## 2. Overview / 總覽

```
                     ┌──────────────────────── Browser / 瀏覽器 ────────────────────────┐
                     │  Web app: UI + protobuf codec + RPC client + feature modules      │
                     └──────────────┬───────────────────────────────┬────────────────────┘
                        WebSocket (raw RPC bytes)          WebSocket (raw RPC bytes)
                                    │                               │
          ┌─────────────────────────▼──────────┐   ┌────────────────▼─────────────────┐
          │ Wi-Fi board firmware (ESP32-S2)     │   │ Desktop bridge (Python)           │
          │ Wi-Fi, HTTP, WebSocket, auth, OTA   │   │ HTTP, WebSocket, USB serial       │
          │ Expansion protocol client           │   │ RPC session + CLI passthrough     │
          └─────────────────────────┬──────────┘   └────────────────┬─────────────────┘
                 UART (GPIO 13/14), Expansion frames          USB CDC serial
                                    │                               │
                     ┌──────────────▼───────────────────────────────▼────────────────────┐
                     │ Flipper Zero (official firmware): RPC service                     │
                     │   + optional helper FAP on SD card (CLI runner, LED/vibration)     │
                     └───────────────────────────────────────────────────────────────────┘
```

**Key principle: thin backends.** Both backends only move RPC bytes between the browser and the Flipper,
plus a few things that cannot live in a browser (Wi-Fi, authentication, firmware update, USB access).
Encoding and decoding protobuf, screen rendering, button handling, file operations and every feature are
implemented in the web app.

**核心原則：後端越薄越好。** 兩種後端都只負責在瀏覽器和 Flipper 之間搬運 RPC 位元組，再加上瀏覽器做不到的幾件事
（Wi-Fi、身分驗證、韌體更新、USB 存取）。protobuf 編解碼、畫面繪製、按鍵處理、檔案操作和所有功能都在網頁裡實作。

## 3. Components / 元件

### 3.1 Web app (`web/`) / 網頁

- Plain HTML/CSS/JS, no framework and no build step required. Served gzip-compressed.
- A **hand-written minimal protobuf codec** covering only the RPC messages in use (keeps the size small;
  a full protobuf library is not needed).
- An **RPC client**: command IDs, `has_next` multi-part responses, request timeouts, and a single queue so
  that commands are not interleaved.
- **Feature modules** built on the client: screen mirror, buttons (short/long press), storage browser,
  app launcher, generic CLI console, LED (colors, rainbow neon, backlight)/vibration, dolphin mood
  (reads and rewrites `/int/.dolphin.state`, then reboots), keypad lock state with an **Unlock** button and
  an optional "unlock before keys" toggle (off by default), and a **TV view** (below).
- **TV view** (`tv.html`): the screen alone, black around it, at the largest whole-number scale, meant to be
  cast to a TV with Chrome's built-in *Cast tab* (right-click → Cast…). It receives frames from the remote
  page through a `BroadcastChannel` instead of opening its own backend connection (a second connection
  would take over the first), and passes keyboard keys back. The casting browser has to stay open.
- **Cast button**: where the page is a secure context (HTTPS, or the bridge on `127.0.0.1`), the Presentation
  API opens Chrome's device picker and Chrome itself shows `tv.html` on the chosen Cast device, rendered in
  a hidden tab. Frames then go over the `PresentationConnection` (binary messages = frames, text = JSON
  state). Chrome offers this API only to secure contexts, so on the board's plain `http://` page the
  click fails (the error shows in the status line and the console); cast the TV view with right-click →
  Cast… there.
- **Capability detection**: on connect, the backend reports what it supports (e.g. `cli: native`,
  `cli: helper`, `ota`), and the UI hides or adapts features accordingly.

---

- 純 HTML/CSS/JS，不用框架，也不需要建置步驟。以 gzip 壓縮後提供。
- **手寫的精簡 protobuf 編解碼器**，只涵蓋用到的 RPC 訊息（保持檔案小，不需要完整的 protobuf 函式庫）。
- **RPC 用戶端**：command ID、`has_next` 多段回應、請求逾時，以及單一佇列避免指令交錯。
- 建在用戶端上的**功能模組**：畫面鏡像、按鍵（短按／長按）、檔案瀏覽、App 啟動、通用 CLI 主控台、LED（顏色、七彩霓虹、背光）／震動、海豚難過值（讀寫 `/int/.dolphin.state` 後重開機）、按鍵鎖狀態與 **Unlock** 按鈕、可選的「按鍵前先解鎖」（預設關閉），以及 **TV view**（見下）。
- **TV view**（`tv.html`）：只顯示螢幕，四周黑底，以最大整數倍放大，用 Chrome 內建的「投放分頁」（右鍵 → 投放…）投到電視。畫面經 `BroadcastChannel` 從遙控頁取得，不另開後端連線（第二條連線會接手第一條），鍵盤按鍵也會傳回遙控頁。投放期間瀏覽器要保持開著。
- **Cast 按鈕**：網頁在安全環境時（HTTPS，或 `127.0.0.1` 上的橋接程式），用 Presentation API 叫出 Chrome 的裝置選單，由 Chrome 自己在隱藏分頁裡顯示 `tv.html` 並送到選定的 Cast 裝置。畫面改經 `PresentationConnection` 傳送（二進位＝畫面，文字＝JSON 狀態）。Chrome 只在安全環境提供這個 API，所以在板子的 `http://` 頁面上按下會失敗（錯誤顯示在狀態列與 Console），那裡請改用 TV view＋右鍵 → 投放…。
- **能力偵測**：連線時由後端回報支援哪些功能（例如 `cli: native`、`cli: helper`、`ota`），介面依此隱藏或調整功能。

### 3.2 Wire format between browser and backend / 瀏覽器與後端之間的格式

- One WebSocket per browser session.
- **Binary messages** carry raw RPC bytes exactly as the Flipper sends and receives them
  (varint length-delimited `PB_Main`). Backends do not parse them, except for the minimum needed to
  enforce single-client access.
- **One controller, any viewers.** Only the controller's bytes reach the Flipper; the Flipper's bytes go to
  the controller and to every viewer. A controller that is taken over stays connected as a viewer, so a page
  that feeds a TV keeps its picture while another client (another page, a script) drives the Flipper; when
  the controller leaves, the most recent viewer is promoted. Details: [PROTOCOL.md](PROTOCOL.md) §2.2.
  / **一個控制者、任意個觀看者。**只有控制者的位元組會送到 Flipper；Flipper 的位元組送給控制者與每個觀看者。
  被接手的控制者會以觀看者身分保持連線，所以供應電視畫面的頁面在其他用戶端（另一個頁面、腳本）操作 Flipper 時
  仍有畫面；控制者離開時，最近的觀看者會被升為控制者。
- **Text messages** carry a small JSON control channel: `hello` (capabilities, backend type, versions),
  `auth`, `status` (Flipper connected / disconnected), and backend-specific operations such as `cli`
  (desktop only) and `ota`. Full spec: [PROTOCOL.md](PROTOCOL.md) §2.

---

- 每個瀏覽器工作階段一條 WebSocket。
- **二進位訊息**承載原始 RPC 位元組，與 Flipper 收發的格式完全相同（以 varint 標示長度的 `PB_Main`）。
  後端不解析內容，只在必要時做最低限度的處理，以確保同時只有一個用戶端。
- **文字訊息**是精簡的 JSON 控制通道：`hello`（能力、後端類型、版本）、`auth`、`status`（Flipper 連線／斷線），
  以及後端專屬的操作，例如 `cli`（僅桌面版）與 `ota`。完整規格見 [PROTOCOL.md](PROTOCOL.md) §2。

### 3.3 Wi-Fi board firmware (`firmware/`) / Wi-Fi 板韌體

Target: official Flipper Zero Wi-Fi Dev Board v1 (ESP32-S2-WROVER, 4 MB flash, 2 MB PSRAM).
Framework: Arduino on PlatformIO (ESP-IDF APIs where needed).

目標硬體：官方 Flipper Zero Wi-Fi Dev Board v1（ESP32-S2-WROVER，4 MB flash、2 MB PSRAM）。
開發框架：PlatformIO 上的 Arduino（需要時直接呼叫 ESP-IDF API）。

| Module / 模組 | Responsibility / 職責 |
|---|---|
| Wi-Fi | Client mode (joins a network) or access point mode (its own network), chosen in the settings; falls back to a setup access point when the saved network does not work. / Client 模式（連上網路）或熱點模式（自己開網路），在設定中切換；已存網路連不上時改開設定用熱點。 |
| Discovery / 探索 | mDNS hostname (e.g. `flipper.local`). / mDNS 主機名稱。 |
| HTTP | Serves the gzip web app from the asset partition; default port 80 (configurable). / 從資源分割區提供 gzip 網頁；預設 80 埠（可設定）。 |
| WebSocket | Bridges binary RPC bytes and JSON control messages. / 轉送二進位 RPC 與 JSON 控制訊息。 |
| Expansion client / Expansion 用戶端 | Implements the Expansion Module protocol (§4). / 實作 Expansion Module 協定（§4）。 |
| Auth / 驗證 | Password login, session token, single active controller; other logged-in clients watch as viewers. / 密碼登入、session token、同時只允許一個控制者；其他已登入的用戶端以觀看者身分觀看。 |
| OTA | Firmware A/B update and web asset upload (§6). / 韌體 A/B 更新與網頁資源上傳（§6）。 |
| Wi-Fi tools / Wi-Fi 工具 | Receive-only recon jobs, off by default (§11). / 只收不送的偵察工作，預設關閉（§11）。 |

#### Setup and login / 設定與登入

- Settings live in NVS (namespace `fwr`): Wi-Fi mode, network name and password, access point name and password, admin password hash (PBKDF2-SHA256,
  random salt), hostname (default `flipper`), HTTP port (default 80). Nothing is compiled in.
- At boot the board tries the saved network for 20 s. Without settings, or if that fails, it starts **setup
  mode**: a WPA2 access point `FLIPPER-SETUP-XXXX` with a random 8-character password that is new on every
  boot, a captive DNS, and the setup page on port 80. The name and password are shown on the **Flipper's
  screen** (RPC virtual display), so only someone holding the Flipper can join. Any Flipper key closes that
  screen (a short press on the board's BOOT button shows it again); it also closes when a phone joins or after
  5 minutes.
- **Access point mode** (chosen in the settings): the board opens its own WPA2 network with the saved name and
  password (8–63 characters) instead of joining one; the remote is at `http://192.168.4.1/` (mDNS also answers
  there). Useful where no other network is available; phones joined to it have no internet.
- The setup access point also serves the login page once an admin password exists, so the remote can be used
  there after logging in when the saved network is down.
- In setup mode the board keeps retrying the saved network (every 60 s, only while nobody is on the access
  point) and reboots into normal mode once it works. In normal mode, 3 minutes offline cause a reboot, which
  leads to setup mode if the network stays down.
- The setup page chooses the Wi-Fi mode, scans for networks and sets the network, Wi-Fi password, access point
  name and password, admin password, hostname and port.
  Once an admin password exists, changing settings needs a login or the current admin password, even in
  setup mode.
- Holding BOOT for 5 s erases all settings (forgotten password).

---

- 設定存在 NVS（命名空間 `fwr`）：Wi-Fi 模式、網路名稱與密碼、熱點名稱與密碼、管理密碼雜湊（PBKDF2-SHA256、隨機 salt）、主機名稱
  （預設 `flipper`）、HTTP 埠（預設 80）。韌體內不編譯任何帳密。
- 開機時先試已存的網路 20 秒。沒有設定或連不上時進入**設定模式**：WPA2 熱點 `FLIPPER-SETUP-XXXX`，
  密碼為每次開機隨機產生的 8 個字元，加上 captive DNS 與 80 埠的設定頁。熱點名稱與密碼顯示在
  **Flipper 螢幕**上（RPC 虛擬螢幕），只有拿著 Flipper 的人才能連上。按 Flipper 任一鍵即關閉該畫面
  （短按板子的 BOOT 鈕可再顯示）；有手機連上熱點或滿 5 分鐘也會自動關閉。
- **熱點模式**（在設定中選擇）：板子不連其他網路，改用已存的名稱與密碼（8–63 字元）開自己的 WPA2 網路；
  遙控頁在 `http://192.168.4.1/`（mDNS 也可用）。適合沒有其他網路的場合；連上的手機不會有網際網路。
- 已設管理密碼時，設定熱點也提供登入頁，已存網路斷線時登入後仍可在那裡遙控。
- 設定模式中會持續重試已存的網路（每 60 秒，且只在沒有人連著熱點時），連上後重開進一般模式。
  一般模式下離線 3 分鐘會重開機；若網路仍不通就進入設定模式。
- 設定頁可選 Wi-Fi 模式、掃描網路，設定網路、Wi-Fi 密碼、熱點名稱與密碼、管理密碼、主機名稱與埠。設過管理密碼後，即使在設定模式，
  變更設定也需要登入或輸入目前的管理密碼。
- 按住 BOOT 5 秒會清除所有設定（忘記密碼時使用）。

### 3.4 Desktop bridge (`bridge/`) / 桌面橋接程式

- Python 3.9+, standard library only (POSIX serial, so macOS and Linux).
- Opens the Flipper's USB serial port, starts an RPC session (`start_rpc_session`), and exposes the same
  HTTP + WebSocket interface as the firmware.
- Because the USB port also offers the text CLI, the bridge provides **native CLI passthrough**: it
  temporarily leaves the RPC session, runs the command line, collects the output, and re-enters RPC.
  The screen stream pauses briefly during this switch.
- Used for development (fast iteration without flashing) and as a USB alternative to the Wi-Fi board.

---

- Python 3.9 以上，只用標準函式庫（POSIX 序列埠，所以支援 macOS 與 Linux）。
- 開啟 Flipper 的 USB 序列埠，啟動 RPC 工作階段（`start_rpc_session`），並提供與韌體相同的 HTTP + WebSocket 介面。
- USB 序列埠同時提供文字 CLI，所以橋接程式支援**原生 CLI 轉送**：暫時離開 RPC 工作階段、執行指令、收集輸出，
  再回到 RPC。切換期間畫面串流會短暫停頓。
- 用途：開發時快速迭代（不需燒錄），也可當作 Wi-Fi 板以外的 USB 用法。

### 3.5 Helper FAP (`helper-fap/`) / 輔助 App

The Expansion RPC session has **no text CLI**, and RPC has no commands for the RGB LED or the vibration
motor. A small Flipper app fills the gap.

Expansion 的 RPC 工作階段**沒有文字 CLI**，RPC 也沒有控制 RGB LED 或震動馬達的指令。由一個小型 Flipper App 補足。

- Installed on the SD card (`/ext/apps/Tools/fwr_helper.fap`); the web app installs and updates it through
  RPC storage writes, without reflashing the board.
- Launched through RPC **app start** with the argument `RPC`, which gives it the RPC context. Before
  launching, the web app checks RPC **app lock status**; if another app is open, the UI asks the user to
  return to the desktop. Protocol: [PROTOCOL.md](PROTOCOL.md) §3.
- **Generic CLI runner:** opens the system CLI command registry (`furi_record_open(RECORD_CLI)`), creates a
  pipe (`pipe_alloc`) and a private shell (`cli_shell_alloc`), types the command line, and streams the output
  back via RPC **app data exchange**. All of these are public in the official SDK (API 88.x).
- Creates **no view port**, so the screen keeps showing the desktop while it runs.
- Exits shortly after the last request, so it does not keep the loader locked.

**Results on a Flipper Zero, firmware 1.5.1** (`web/test/helper_live.mjs`, bridge in `--cli helper` mode):

| Question / 問題 | Result / 結果 |
|---|---|
| Start-up latency | 60–80 ms from app start to `APP_STARTED`; first answer after 70–90 ms; exit about 5 ms. |
| Side effects | None seen: no screen frame during start or exit, no sound. |
| Keypad-locked desktop | App start works; the desktop stays locked and the lock screen stays visible. |
| Another app open | App start fails with `ERROR_APP_SYSTEM_LOCKED`; the web app shows "return to the desktop". |
| Commands that run | `info`, `device_info`, `uptime`, `date`, `free`, `free_blocks`, `power`, `input`, `storage`, `loader`, `log`, `top`, `neofetch` (all flagged parallel-safe in the firmware). |
| Commands refused | `led`, `vibro`, `gpio`, `i2c`, `sysctl`, `crypto`, `bt`, `update`, `js`, `ir`, `subghz`, `rfid`, `ikey`, `onewire`, `buzzer` ("cannot be run while an application is open"). |
| LED / vibration | Done by the helper through the notification service (`fallback`). Both work. |
| LED after exit | The color stays after the helper exits (same internal layer as the `led` command). It replaces the charge indicator until the charge state changes again. |
| Endless commands | `top`, `log`: Ctrl-C on timeout returns to the prompt; the shell stays usable. |

Caveat: the helper's private shell registers `help`, `?` and `exit` in the shared command registry and
removes them when it stops. A USB CLI session that was already open then reports "could not find command
`help`"; a new USB session has them again. The Wi-Fi board has no USB CLI, so this only matters during
development.

---

- 安裝在 SD 卡上（`/ext/apps/Tools/fwr_helper.fap`）；網頁透過 RPC 寫檔安裝與更新，不需重燒 Wi-Fi 板。
- 透過 RPC **app start** 帶參數 `RPC` 啟動，藉此取得 RPC context。啟動前網頁先查 RPC **app lock status**，
  若有其他 App 開著，介面會請使用者回到主畫面。協定見 [PROTOCOL.md](PROTOCOL.md) §3。
- **通用 CLI 執行器：** 開啟系統 CLI 指令表（`furi_record_open(RECORD_CLI)`），建立 pipe（`pipe_alloc`）與
  私有 shell（`cli_shell_alloc`），把指令打進去，再透過 RPC **app data exchange** 把輸出逐段傳回網頁。
  這些在官方 SDK（API 88.x）中都是公開的。
- **不建立 view port**，執行時螢幕仍顯示主畫面。
- 最後一個請求後很快就結束，不會一直佔著 loader。

**實測結果（Flipper Zero，韌體 1.5.1）**（`web/test/helper_live.mjs`，橋接程式使用 `--cli helper` 模式）：

| 問題 | 結果 |
|---|---|
| 啟動延遲 | app start 到 `APP_STARTED` 約 60–80 ms；第一個回覆約 70–90 ms；結束約 5 ms。 |
| 副作用 | 沒有觀察到：啟動與結束時沒有畫面更新、沒有聲音。 |
| 主畫面按鍵鎖定 | 可以啟動；主畫面維持鎖定，鎖定畫面不變。 |
| 有其他 App 開著 | 啟動失敗（`ERROR_APP_SYSTEM_LOCKED`），網頁顯示「請回到主畫面」。 |
| 可執行的指令 | `info`、`device_info`、`uptime`、`date`、`free`、`free_blocks`、`power`、`input`、`storage`、`loader`、`log`、`top`、`neofetch`（都是韌體中標記為可並行的指令）。 |
| 被拒絕的指令 | `led`、`vibro`、`gpio`、`i2c`、`sysctl`、`crypto`、`bt`、`update`、`js`、`ir`、`subghz`、`rfid`、`ikey`、`onewire`、`buzzer`（"cannot be run while an application is open"）。 |
| LED／震動 | 由輔助 App 透過通知服務處理（`fallback`），兩者都正常。 |
| 結束後的 LED | 輔助 App 結束後顏色維持（與 `led` 指令同一個內部層）。它會蓋掉充電指示燈，直到充電狀態下次改變。 |
| 不會結束的指令 | `top`、`log`：逾時送出 Ctrl-C 後回到提示字元，shell 仍可繼續使用。 |

注意：輔助 App 的私有 shell 會在共用指令表中註冊 `help`、`?`、`exit`，停止時再移除。原本已開著的 USB CLI
工作階段之後會顯示 "could not find command `help`"；重新開一個 USB 工作階段就恢復。Wi-Fi 板沒有 USB CLI，
所以只影響開發時。

### 3.6 Generic CLI, unified / 統一的通用 CLI

The web app calls one function, `cli(line) → output`. The backend decides how:

網頁只呼叫一個函式 `cli(line) → output`，由後端決定執行方式：

| Backend / 後端 | Path / 路徑 | Constraint / 限制 |
|---|---|---|
| Desktop bridge / 桌面橋接 | Native USB CLI / 原生 USB CLI | Screen pauses briefly. / 畫面短暫停頓。 |
| Wi-Fi board / Wi-Fi 板 | Helper FAP | Only when no other app is running; some commands are refused (§3.5). / 只能在沒有其他 App 執行時；部分指令會被拒絕（§3.5）。 |
| USB bridge `--cli helper` / USB 橋接 `--cli helper` | Helper FAP | Same as the Wi-Fi board, for testing. / 與 Wi-Fi 板相同，供測試用。 |

New CLI-based features are therefore added in the web app only.

因此新增以 CLI 為基礎的功能時，只需要改網頁。

## 4. Expansion Module protocol / Expansion Module 協定

Summary of the official protocol (firmware 1.5.x, `applications/services/expansion/`):

官方協定摘要（韌體 1.5.x，`applications/services/expansion/`）：

- UART on GPIO 13 (TX) / 14 (RX) when **Settings → Expansion Modules → Listen UART = USART**.
  / 在 **Settings → Expansion Modules → Listen UART = USART** 時使用 GPIO 13（TX）/ 14（RX）。
- Frame = 1-byte type + contents + 1-byte XOR checksum. Types: Heartbeat (1), Status (2), BaudRate (3),
  Control (4), Data (5). / Frame 由 1 byte 類型、內容、1 byte XOR 校驗組成。
- Data frames carry at most **64 bytes**. **Every frame must be answered by a Status frame**
  (stop-and-wait). / Data frame 最多 **64 bytes**，**每個 frame 都要以 Status frame 回應**（停等式）。
- Inactivity timeout **250 ms** (heartbeats keep the link alive); **25 ms** dead time after a baud change.
  / 閒置逾時 **250 ms**（靠 heartbeat 維持）；換速率後有 **25 ms** 靜止期。
- Handshake: module pulls RX low → Flipper sends Heartbeat → module sends BaudRate (at 9600) → Status OK →
  both switch baud → module sends Control `StartRpc` → Data frames carry the RPC byte stream.
  / 握手：模組拉低 RX → Flipper 送 Heartbeat → 模組以 9600 送 BaudRate → Status OK → 雙方換速率 →
  模組送 Control `StartRpc` → 之後 Data frame 承載 RPC 位元組流。

The expansion service only listens while no app has taken over the UART (e.g. GPIO tools). When such an app
runs, the link drops and the firmware must reconnect afterwards.

只有在沒有 App 佔用 UART（例如 GPIO 工具）時，Expansion 服務才會監聽。這類 App 執行時連線會中斷，之後韌體要自動重連。

Measured (firmware 0.3.1, Flipper 1.5.1, Wi-Fi RSSI about -45 dBm; `web/test/link_bench.mjs`,
`web/test/baud_sweep.mjs`):

| Baud / 速率 | Ping 200 B (median) | Write / 寫入 | Read / 讀取 | Menu (fps, press→frame) / 選單 |
|---|---|---|---|---|
| 230400 | 31 ms | 15.6 KB/s | 14.6 KB/s | 11.9 fps, 95 ms |
| 460800 | 21 ms | 24.8 KB/s | 24.6 KB/s | |
| **921600 (default)** | 16 ms | 40 KB/s | 37 KB/s | 18.3 fps, 58 ms |
| 1000000 | 15 ms | 43 KB/s | 38 KB/s | |
| 1500000 | fails (ack timeout) | | | |

- 921600 and 1000000 were stable with 256 KB write/read/verify runs; 1500000 failed every time. The default
  is 921600, leaving a margin. An empty ping takes about 10 ms over Wi-Fi.
- The screen stream sends a frame only when the screen changes (about 2 fps on an idle desktop).
- A file upload arrives over Wi-Fi faster than the UART drains it: the transmit buffer is 128 KB in PSRAM
  and the web app sends large requests in 4 KB slices after asking for the free space (`txfree`, PROTOCOL §2).
- Power: the Flipper draws about 85 mA from its battery with the board joined to a network and idle
  (Flipper `info power`, battery current), so a full battery lasts roughly a day. GPIO power stays on at the
  desktop: the board ran from the Flipper alone with no USB on either device.

實測（韌體 0.3.1、Flipper 1.5.1、Wi-Fi 訊號約 -45 dBm）：如上表。

- 921600 與 1000000 在 256 KB 讀寫驗證都穩定，1500000 每次都失敗。預設採 921600 以保留餘裕。空 ping 經
  Wi-Fi 約 10 ms。
- 畫面串流只在畫面改變時送出（桌面靜置約 2 fps）。
- 上傳檔案時 Wi-Fi 收資料比 UART 送出快：傳送緩衝改為 PSRAM 中的 128 KB，網頁把大請求切成 4 KB，每段先詢問
  剩餘空間（`txfree`，PROTOCOL §2）。
- 耗電：板子連上網路、閒置時，Flipper 電池放電約 85 mA（Flipper `info power` 的電池電流），滿電約可用一天。
  停在主畫面時 GPIO 持續供電：兩台都不接 USB 時板子只靠 Flipper 供電仍正常運作。

## 5. RPC subset / 使用的 RPC 子集

Initial set (from the official `flipperzero-protobuf` definitions):

初始集合（取自官方 `flipperzero-protobuf` 定義）：

| Area / 類別 | Messages / 訊息 |
|---|---|
| System | ping, device info, reboot |
| GUI | start/stop screen stream, screen frame, send input event |
| Storage | list, read, write, stat, delete, mkdir |
| App | start, lock status, exit, data exchange |
| Desktop | is locked, unlock, status subscribe (lock state pushed) |

The protobuf definitions are pinned to the version matching the supported Flipper firmware
(see [PROTOCOL.md](PROTOCOL.md)).

protobuf 定義會鎖定在與支援的 Flipper 韌體相符的版本（見 [PROTOCOL.md](PROTOCOL.md)）。

## 6. Flash layout and updates / Flash 配置與更新

4 MB flash, partition table (`firmware/partitions.csv`; the firmware is about 990 KB of a 1088 KB slot):

4 MB flash，分割表（`firmware/partitions.csv`；韌體約 990 KB，槽大小 1088 KB）：

| Partition / 分割區 | Size / 大小 | Content / 內容 |
|---|---|---|
| bootloader, partition table, nvs, otadata | 64 KB | System / 系統 |
| `web_a` | 1088 KB | Remote firmware, slot A / 遙控韌體 A 槽 |
| `web_b` | 1088 KB | Remote firmware, slot B / 遙控韌體 B 槽 |
| `other` | 1536 KB | Reserved for a future second firmware (§8) / 保留給日後的第二個韌體（§8） |
| `assets` | 320 KB | Web app files (LittleFS) / 網頁檔案（LittleFS） |

App partitions are 64 KB aligned; the total is exactly 4096 KB.

App 分割區以 64 KB 對齊，總和剛好 4096 KB。

Updates over Wi-Fi (Phase 5, firmware 0.5.0 and later; API in [PROTOCOL.md](PROTOCOL.md) §2.4):

- **Firmware OTA (A/B):** `POST /api/ota/firmware` streams the image into the slot that is **not** running
  (`web_a` ↔ `web_b`); `other` and the running slot are never written. Before the boot partition is switched
  the image must pass three checks: it contains this firmware's marker string (`FWR-IMAGE:flipper-wifi-remote:`
  plus its version, so another project's firmware is refused), the SHA-256 of the upload matches the
  `X-Content-SHA256` header when one is sent, and `esp_ota_end()` validates the ESP image (segments, checksum
  and the appended SHA-256). Then the board restarts into it.
- **Rollback:** the bootloader is built with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`, so a new image starts in
  the *pending verify* state. Arduino's automatic confirmation is turned off (`verifyRollbackLater()`); the
  firmware confirms itself with `esp_ota_mark_app_valid_cancel_rollback()` once Wi-Fi has been up and the web
  server running for 10 s in normal mode. If that has not happened 90 s after boot (no network, setup mode,
  hang in the loop) it restarts, and the bootloader goes back to the previous slot, which is marked *aborted*.
  A crash loop ends the same way. Uploads are refused while the running image is still pending.
- **Web asset upload:** `POST /api/ota/assets` takes a LittleFS image of the whole `assets` partition (what
  `pio run -t buildfs` makes from `web/`). It is received into PSRAM, checked (size, SHA-256, LittleFS
  superblock), and only then is the file system unmounted, the partition rewritten and mounted again. No
  restart; open pages pick up the new files on reload.
- **Sessions over a restart:** login tokens are copied to RTC memory right before a deliberate restart (update,
  settings) and taken back after a software reset, so the updating tool or page stays logged in. A power cycle
  or crash still logs everyone out.
- **Progress:** every logged-in WebSocket gets `{"type":"ota",...}` messages; `GET /api/ota` reports the
  running slot, its state, the other slot's version and state, and the slot of the last rollback.
- **Tools:** `tools/deploy.mjs` builds and uploads (web app, firmware or both) and waits until a new firmware
  has confirmed itself or rolled back; the settings page has the same uploads. The env `devboard-broken`
  builds an image that never confirms itself, for `deploy.mjs --broken-test`.
- **First flash** requires USB (BOOT button). It writes slot A and `boot_app0.bin` (boot selection), so a USB
  flash is also the recovery path after Wi-Fi updates. Every later update goes over Wi-Fi.
- If `assets` is ever too small, the web app can be stored on the Flipper's SD card and read through RPC
  storage (slower first load, then cached by the browser).

Measured on the real board (home Wi-Fi): web app image (320 KB) uploaded in about 3 s, about 10 s for the
whole `deploy.mjs --web` including the build; firmware (about 875 KB) uploaded in 16–21 s, then about 10 s
until the new firmware has restarted and confirmed itself. The rollback test came back to the previous slot
about 95 s after the upload.

---

透過 Wi-Fi 更新（第 5 階段，韌體 0.5.0 起；API 見 [PROTOCOL.md](PROTOCOL.md) §2.4）：

- **韌體 OTA（A/B）：** `POST /api/ota/firmware` 把映像串流寫入**沒在執行**的槽（`web_a` ↔ `web_b`），
  絕不寫 `other` 或執行中的槽。切換開機分割區前必須通過三項檢查：含有本韌體的標記字串
  （`FWR-IMAGE:flipper-wifi-remote:` 加版本，其他專案的韌體會被拒絕）、有送 `X-Content-SHA256` 標頭時上傳內容的
  SHA-256 必須相符、`esp_ota_end()` 驗證 ESP 映像（區段、checksum 與附加的 SHA-256）。之後板子重開進新韌體。
- **Rollback：** bootloader 以 `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` 建置，新映像開機時處於「待驗證」狀態。
  關掉 Arduino 的自動確認（`verifyRollbackLater()`），改由韌體在一般模式下 Wi-Fi 連上且網頁伺服器運作滿 10 秒後，
  呼叫 `esp_ota_mark_app_valid_cancel_rollback()` 確認自己。開機 90 秒內沒確認（沒網路、設定模式、主迴圈卡住）
  就重開，bootloader 會回到先前的槽，並把新槽標為 *aborted*。不斷當機重開也是同樣結果。執行中的映像尚未確認時拒絕上傳。
- **網頁資源上傳：** `POST /api/ota/assets` 接收整個 `assets` 分割區的 LittleFS 映像（`pio run -t buildfs` 由 `web/`
  產生）。先收進 PSRAM 並檢查（大小、SHA-256、LittleFS superblock），通過後才卸載檔案系統、改寫分割區、重新掛載。
  不需重開；已開啟的頁面重新載入就是新檔案。
- **重開時保留登入：** 刻意重開（更新、改設定）前把登入 token 複製到 RTC 記憶體，軟體重開後取回，
  所以正在更新的工具或頁面不必重新登入。斷電或當機仍會讓所有人登出。
- **進度：** 所有已登入的 WebSocket 會收到 `{"type":"ota",...}`；`GET /api/ota` 回報執行中的槽與狀態、
  另一槽的版本與狀態，以及上次 rollback 的來源槽。
- **工具：** `tools/deploy.mjs` 建置並上傳（網頁、韌體或兩者），並等到新韌體確認自己或已 rollback；設定頁也有同樣的上傳功能。
  env `devboard-broken` 會建出永遠不確認自己的映像，供 `deploy.mjs --broken-test` 使用。
- **第一次燒錄**需要 USB（按 BOOT 鈕）。它寫入 A 槽與 `boot_app0.bin`（開機選擇），所以 USB 燒錄也是 Wi-Fi 更新後的救援方式。
  之後所有更新都走 Wi-Fi。
- 若 `assets` 不夠用，網頁可以改放在 Flipper 的 SD 卡上，透過 RPC 讀取（第一次載入較慢，之後由瀏覽器快取）。

實機量測（家用 Wi-Fi）：網頁映像（320 KB）上傳約 3 秒，含建置的 `deploy.mjs --web` 全程約 10 秒；韌體（約 875 KB）
上傳 16–21 秒，之後約 10 秒新韌體完成重開並確認。rollback 測試在上傳後約 95 秒回到先前的槽。

## 7. Security / 安全性

Generic RPC plus generic CLI means **full control of the Flipper**, including deleting files.

通用 RPC 加通用 CLI 等於**完全控制 Flipper**，包括刪除檔案。

- Password required on the Wi-Fi board; no default password — set during first setup. Stored as a salted
  PBKDF2-SHA256 hash; wrong guesses are throttled (1 s doubling to 60 s).
  / Wi-Fi 板必須設定密碼；沒有預設密碼，在初次設定時設定。以加 salt 的 PBKDF2-SHA256 雜湊儲存；
  猜錯會被節流（1 秒起倍增，最多 60 秒）。
- The WebSocket only forwards anything after login (session token); one active controller at a time, and
  only logged-in clients can be viewers.
  Protected HTTP endpoints need the same token ([PROTOCOL.md](PROTOCOL.md) §2.4).
  / 登入（session token）後 WebSocket 才會轉送任何資料；同時只允許一個控制者，也只有已登入的用戶端能當觀看者。受保護的 HTTP 端點需要同一個 token。
- The setup access point is protected by a random password shown only on the Flipper's screen, and only
  appears when no saved network works.
  / 設定用熱點以只顯示在 Flipper 螢幕上的隨機密碼保護，只在沒有可用的已存網路時出現。
- OTA and asset uploads require the same login, and only one upload runs at a time. A firmware upload must
  carry this project's image marker and pass ESP-IDF image validation; there is no code signing, so anyone
  with the admin password can install modified firmware of this project.
  / OTA 與資源上傳需要同樣的登入，且同時只能有一個上傳。韌體上傳必須帶有本專案的映像標記並通過 ESP-IDF
  映像驗證；沒有程式碼簽章，所以知道管理密碼的人可以安裝修改過的本專案韌體。
- No TLS on the local network (an ESP32-S2 limitation in practice); intended for trusted home networks only.
  / 區網內不使用 TLS（實務上 ESP32-S2 的限制）；僅適用於可信任的家用網路。
- The desktop bridge binds to `127.0.0.1` by default. / 桌面橋接程式預設只綁定 `127.0.0.1`。

## 8. The `other` slot / `other` 槽

Reserved for a future second firmware; nothing writes to it, and updates only ever touch `web_a`/`web_b`.
Tools that need the radio for themselves (monitor mode) do not need a second firmware: the remote firmware
runs them as short jobs that leave the network and come back (§11).

保留給日後的第二個韌體；沒有任何東西會寫入它，更新只會動到 `web_a`／`web_b`。需要獨佔無線電的工具（監聽模式）
不需要第二個韌體：遙控韌體把它們做成會暫時離開網路、再自己接回的短工作（§11）。

## 9. Casting to a TV / 投放到電視

Three ways to show the screen on a Google Cast device were compared:

| Way | Verdict |
|---|---|
| **TV view + Chrome "Cast tab"** | Chosen. No SDK, no registration, works with both backends; Chrome encodes the tab as video, so the sending computer stays on. Verified on a real Cast device. |
| **Presentation API (Cast button)** | Added as a one-click shortcut for secure contexts (HTTPS, localhost). Same Chrome tab casting underneath, so the same limits. Verified on a real Cast device. |
| Cast Web Sender SDK + Default Media Receiver | Not practical. The SDK needs a secure context (HTTPS or localhost), which the board's `http://` page is not. The receiver plays HLS/DASH/MP4/WebM or still images, not MJPEG or raw frames; neither the board nor the standard-library bridge can encode video, and reloading still images is slow and flickers. |
| Custom receiver app | Not done. Needs a paid Cast developer registration and an HTTPS-hosted receiver; an HTTPS page cannot open `ws://` to the board (mixed content), so frames would have to be relayed by a sender page, which again needs a secure context. |

比較了三種把畫面顯示到 Google Cast 裝置的方法：

| 方式 | 結論 |
|---|---|
| **TV view＋Chrome「投放分頁」** | 採用。不需 SDK、不需註冊，兩種後端都能用；由 Chrome 把分頁編成影片，所以送出端電腦要開著。已在實際的 Cast 裝置上驗證。 |
| **Presentation API（Cast 按鈕）** | 加為一鍵捷徑，限安全環境（HTTPS、localhost）。底層一樣是 Chrome 分頁投放，限制相同。已在實際的 Cast 裝置上驗證。 |
| Cast Web Sender SDK＋預設媒體接收器 | 不實際。SDK 需要安全環境（HTTPS 或 localhost），板子的 `http://` 頁面不符合。接收器只播 HLS/DASH/MP4/WebM 或靜態圖片，不支援 MJPEG 或原始畫面；板子和只用標準函式庫的橋接程式都無法編碼影片，一直換靜態圖片又慢又會閃。 |
| 自訂接收器 App | 不做。需要付費的 Cast 開發者註冊與 HTTPS 託管的接收器；HTTPS 頁面不能開 `ws://` 連到板子（混合內容），畫面只能由送出端頁面轉送，而那又需要安全環境。 |

## 10. Known limitations / 已知限制

- Power: the Flipper's battery supplies the board, about 85 mA with the board connected and idle (§4), so a
  full battery lasts roughly a day. GPIO power stays on at the desktop.
  / 耗電：板子由 Flipper 電池供電，連線閒置時約 85 mA（§4），滿電約可用一天。停在主畫面時 GPIO 持續供電。
- No TLS on the board, no code signing for firmware updates (§7).
  / 板子沒有 TLS，韌體更新沒有程式碼簽章（§7）。
- The USB bridge needs POSIX serial ports (macOS, Linux).
  / USB 橋接程式需要 POSIX 序列埠（macOS、Linux）。
- Helper-based features (CLI, LED, vibration) only work when no other app is running.
  / 透過輔助 App 的功能（CLI、LED、震動）只能在沒有其他 App 執行時使用。
- Screen refresh rate is limited by UART throughput (§4).
  / 畫面更新率受 UART 吞吐量限制（§4）。

## 11. Built-in Wi-Fi tools / 內建 Wi-Fi 工具

Off by default; switched on in **Settings**. With the switch off, every `/api/recon/*`
request except the status and the switch is refused. The protocol is in [PROTOCOL.md](PROTOCOL.md) §2.5.

預設關閉，在 **Settings** 開啟。關閉時，除了狀態與開關之外的 `/api/recon/*` 請求都會被拒絕。
協定見 [PROTOCOL.md](PROTOCOL.md) §2.5。

**Jobs / 工作.** Every tool is a job run by one task (`firmware/src/recon/`): one job at a time, the last four
results kept in PSRAM. A job declares for its parameters how long it keeps the board off its network:
/ 每個工具都是一個工作，由同一個 task 執行：一次一個，最近四個結果留在 PSRAM。工作會依參數宣告要讓板子離線多久：

- **0 s:** the job stays connected (scans, LAN tools, diagnostics, CSI, fox hunt for an access point, monitor
  on the home channel). / 保持連線（掃描、LAN、診斷、CSI、AP 的 fox hunt、在原本頻道上的 monitor）。
- **N s:** the board broadcasts `leaving` over the WebSocket, waits 0.8 s, leaves (station: disconnect without
  auto-reconnect; own access point: turned off), runs the job with a deadline of N s, turns promiscuous mode off
  and rejoins. The page waits N s and then polls until the result is there (up to 2 minutes).
  / 板子先在 WebSocket 廣播 `leaving`，等 0.8 秒後離線（station：中斷且不自動重連；自己的熱點：關閉），以 N 秒為期限
  執行工作，關閉混雜模式後重新連上。網頁等 N 秒後輪詢，直到拿到結果（最多 2 分鐘）。

While a job has the radio, the offline-to-setup-mode timer is held. Offline jobs are refused while a new
firmware is still confirming itself (§6). A short press on BOOT stops the running job.
/ 工作佔用無線電時，斷網轉設定模式的計時暫停。新韌體尚未確認自己時（§6）拒絕離線工作。短按 BOOT 可停止執行中的工作。

**Limits / 界限.**

- Receive only: no `esp_wifi_80211_tx`, no deauthentication, no fake access points.
  / 只收不送：不呼叫 `esp_wifi_80211_tx`、不發 deauth、不開偽 AP。
- EAPOL (key handshake) frames are counted but never stored, in results or pcap files.
  / EAPOL（金鑰握手）封包只計數，絕不存入結果或 pcap。
- Sweeps cover at most the /24 around the board's own address; the port scan reaches one host the user names,
  only connects and reads the greeting (or sends one `GET /` on HTTP ports); TLS ports are only marked.
  / 掃描範圍最多是板子位址所在的 /24；連接埠掃描只針對使用者指定的一台主機，只連線並讀取開頭訊息（HTTP 埠送一個
  `GET /`）；TLS 埠只標示。
- UPnP descriptions are fetched only from the device that announced them, on the board's own subnet.
  / UPnP 說明只向發出公告的裝置本身、且在板子的子網路內取得。
- A random MAC is never saved; a restart brings back the factory address.
  / 隨機 MAC 不會儲存；重開機就回到出廠位址。

**Memory / 記憶體.** Monitor state, the sighting log (4000 entries), the RSSI history (15 minutes at 1 Hz) and
pcap files live in PSRAM. A capture takes at most 768 KB and keeps 384 KB free; after the capture the buffer
shrinks to its size, and files nobody fetched for a minute are dropped when the next job starts.
/ Monitor 狀態、目擊紀錄（4000 筆）、RSSI 變化（15 分鐘、每秒一筆）與 pcap 都放在 PSRAM。一次擷取最多 768 KB 並保留
384 KB 空間；擷取後緩衝區縮成實際大小，一分鐘沒人下載的檔案會在下一個工作開始時釋放。

**After a crash / 當機之後.** The last 2 KB of the log are kept in RTC memory, which survives a crash (not a
power cycle); `/api/recon` shows them with the reset reason as `last_restart`.
/ 日誌最後 2 KB 保存在 RTC 記憶體，當機重開後仍在（斷電則否）；`/api/recon` 以 `last_restart` 顯示它們與重開原因。

**Vendor names / 廠牌名稱.** `web/data/oui.txt` is built by `tools/build_oui.mjs` from the IEEE MA-L registry
(vendors with at least two prefix blocks, about 100 KB gzipped); the browser looks names up, the board does not.
/ `web/data/oui.txt` 由 `tools/build_oui.mjs` 從 IEEE MA-L 登錄資料產生（至少有兩個區塊的廠商，gzip 後約 100 KB）；
由瀏覽器查詢，板子不查。

## 12. Board LED / 板子的 LED

The Wi-Fi board has an RGB LED on GPIO6 (red), GPIO5 (green) and GPIO4 (blue), lit when the pin is low (the
same wiring as Flipper's own firmware for this board). It is driven by PWM at no more than 8% duty: full
brightness is glaring. API in [PROTOCOL.md](PROTOCOL.md) §2.4.

Wi-Fi 板的 RGB LED 接在 GPIO6（紅）、GPIO5（綠）、GPIO4（藍），低電位點亮（與 Flipper 官方給這塊板子的韌體相同）。
以 PWM 驅動，工作週期最多 8%：全亮太刺眼。API 見 [PROTOCOL.md](PROTOCOL.md) §2.4。

**Status light / 狀態燈** (default; switch in the Device tab, saved / 預設；在 Device 分頁開關並儲存):

| Light / 燈號 | Meaning / 意義 |
|---|---|
| blue blink / 藍燈閃 | joining the saved network / 正在連已存的網路 |
| green 3 s, then dark / 綠燈 3 秒後熄滅 | connected (or own access point up) / 已連線（或自己的熱點已開） |
| yellow slow blink / 黃燈慢閃 | setup access point / 設定熱點 |
| blue / 藍燈 | a Wi-Fi tool runs, still connected / Wi-Fi 工具執行中，仍連線 |
| magenta / 洋紅 | a Wi-Fi tool has taken the board off its network / Wi-Fi 工具讓板子暫時離線 |
| cyan fast blink / 青燈快閃 | firmware or web app upload / 正在接收韌體或網頁更新 |
| red blink (first 4 s) / 紅燈閃（開機前 4 秒） | restarted after a crash, watchdog or brownout / 當機、看門狗或電壓不足後重開 |

**From the web page / 從網頁控制:** a color or a neon cycle, like the Flipper's LED controls; **Status light**
goes back. The board runs its neon itself. When the Flipper's **Neon** starts, the board's starts half a round
apart, so the two LEDs always show opposite hues (180°). The Flipper's colors are sent ahead by the measured
command time so both stay in step. A page closed or reloaded mid-neon cannot stop either LED; the next page
load switches the Flipper LED off and the board back to its status light.

可設定顏色或霓虹循環，操作方式同 Flipper 的 LED；按 **Status light** 回到狀態燈。板子的霓虹由板子自己計算。按下
Flipper 的 **Neon** 時，板子的霓虹從相差半圈的位置開始，所以兩顆燈永遠是相反的色相（180°）；Flipper 的顏色會依實測的
指令時間提前送出，讓兩邊保持同步。霓虹進行中關閉或重新載入頁面時無法停止兩顆燈；下次開頁面會關掉 Flipper 的燈，
並讓板子回到狀態燈。
