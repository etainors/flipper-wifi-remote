# Development plan / 開發計劃

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design. Phases are ordered so that each one is useful and
testable on its own; later phases never require rewriting earlier ones.

設計請見 [ARCHITECTURE.md](ARCHITECTURE.md)。各階段依序安排，每個階段本身都可用、可測試；後面的階段不需要重寫前面的成果。

## Tooling / 工具

| Part / 部分 | Tool / 工具 |
|---|---|
| Web app / 網頁 | Plain JS, any static server for development / 純 JS，開發時用任何靜態伺服器 |
| Desktop bridge / 桌面橋接 | Python 3 |
| Firmware / 韌體 | PlatformIO (Arduino framework for ESP32-S2) / PlatformIO（ESP32-S2 Arduino 框架） |
| Helper FAP / 輔助 App | ufbt (official Flipper SDK) / ufbt（官方 Flipper SDK） |
| Flashing / 燒錄 | esptool (first flash), OTA afterwards / esptool（第一次），之後走 OTA |

## Phase 0 — Groundwork / 基礎準備

- Repository layout, documents, license (MIT, done).
- Pin the `flipperzero-protobuf` version matching the target Flipper firmware; list the exact fields used
  (done: [PROTOCOL.md](PROTOCOL.md) §1).
- Write the JSON control-channel spec (`hello`, `auth`, `status`, `cli`, `ota`) (done: [PROTOCOL.md](PROTOCOL.md) §2).

---

- 建立 repo 結構與文件，授權（MIT，已完成）。
- 鎖定與目標 Flipper 韌體相符的 `flipperzero-protobuf` 版本，列出實際用到的欄位（已完成：[PROTOCOL.md](PROTOCOL.md) §1）。
- 撰寫 JSON 控制通道規格（`hello`、`auth`、`status`、`cli`、`ota`）（已完成：[PROTOCOL.md](PROTOCOL.md) §2）。

**Done when / 完成條件:** specs reviewed; nothing to build yet. / 規格審閱完成；此階段沒有程式要建置。

## Phase 1 — Web app + desktop bridge over USB / 網頁＋USB 桌面橋接

Build the whole web app against the desktop bridge first: fast iteration, no flashing.

先讓整個網頁接上桌面橋接程式：迭代快，不用燒錄。

- Bridge: open the USB serial port, start the RPC session, serve static files, WebSocket passthrough,
  `hello` with capabilities.
- Web app: protobuf codec with unit tests (encode/decode round trips against captured real messages).
- RPC client: command IDs, multi-part responses, timeouts, reconnect.
- Features: screen mirror, buttons (short/long), storage list/read/write, reboot.
- Native CLI passthrough in the bridge + CLI console in the web app.

---

- 橋接程式：開啟 USB 序列埠、啟動 RPC 工作階段、提供靜態檔案、WebSocket 轉送、回報能力的 `hello`。
- 網頁：protobuf 編解碼器與單元測試（用實際擷取的訊息做編碼／解碼來回比對）。
- RPC 用戶端：command ID、多段回應、逾時、重新連線。
- 功能：畫面鏡像、按鍵（短按／長按）、檔案列出／讀取／寫入、重開機。
- 橋接程式的原生 CLI 轉送＋網頁的 CLI 主控台。

**Done when / 完成條件:** the browser mirrors the screen, sends buttons and runs CLI commands through USB,
with no feature logic in the bridge. / 瀏覽器能透過 USB 鏡像畫面、送按鍵、執行 CLI 指令，且橋接程式內沒有功能邏輯。

**Status / 狀態:** done; verified on a Flipper Zero with firmware 1.5.1 (`web/test/live_smoke.mjs`, plus manual checks
in a browser: mirror, buttons, file list, CLI console, reboot with automatic reconnect, takeover).
/ 已完成；在韌體 1.5.1 的 Flipper Zero 上驗證（`web/test/live_smoke.mjs`，並在瀏覽器手動確認：鏡像、按鍵、
檔案列表、CLI 主控台、重開機後自動重連、接手）。

## Phase 2 — Helper FAP / 輔助 App

- Minimal FAP without a view port, started by RPC app start with arguments.
- Experiments (record results in the docs):
  - Which CLI commands run while the helper holds the loader lock.
  - Whether an LED color persists after the helper exits.
  - Behaviour when the desktop is keypad-locked.
  - Start-up latency and visible side effects.
- Generic CLI runner (`cli_shell` + pipe) with output returned via app data exchange.
- Direct LED/vibration fallback through the notification service for commands that are refused.
- Web app: `cli()` via helper, lock-status check, "return to desktop" prompt, install/update the FAP
  through RPC storage.

---

- 不建立 view port 的最小 FAP，由 RPC app start 帶參數啟動。
- 實驗（結果記錄在文件中）：
  - 輔助 App 佔用 loader 時，哪些 CLI 指令能執行。
  - 輔助 App 結束後 LED 顏色是否維持。
  - 主畫面按鍵鎖定時的行為。
  - 啟動延遲與可見的副作用。
- 通用 CLI 執行器（`cli_shell` + pipe），輸出透過 app data exchange 傳回。
- 對被拒絕的指令，改用通知服務直接實作 LED／震動。
- 網頁：透過輔助 App 的 `cli()`、lock status 檢查、「請回到主畫面」提示、透過 RPC 寫檔安裝／更新 FAP。

**Done when / 完成條件:** with the USB bridge in "helper mode" (native CLI disabled), the web app runs CLI
commands, sets the LED and vibrates through the helper. / 在 USB 橋接程式的「輔助模式」（關閉原生 CLI）下，
網頁能透過輔助 App 執行 CLI、設 LED、震動。

**Status / 狀態:** done; verified on a Flipper Zero with firmware 1.5.1 over USB in helper mode
(`web/test/helper_live.mjs`, plus the browser UI: CLI console, LED and vibration, install/update of the FAP).
Results are in [ARCHITECTURE.md](ARCHITECTURE.md) §3.5.
/ 已完成；在韌體 1.5.1 的 Flipper Zero 上以 USB 輔助模式驗證（`web/test/helper_live.mjs`，並在瀏覽器確認
CLI 主控台、LED 與震動、FAP 安裝／更新）。結果見 [ARCHITECTURE.md](ARCHITECTURE.md) §3.5。

## Phase 3 — Firmware MVP / 韌體最小可行版

- PlatformIO project, custom partition table (§6 of the architecture).
- Wi-Fi station with credentials from a local, git-ignored secrets file (replaced by the setup page in Phase 4).
- Expansion protocol client: handshake, baud negotiation, heartbeats, Status acknowledgements, reconnect.
- HTTP static files + WebSocket passthrough with the same `hello`/`status` as the bridge.
- Measurements: highest stable baud rate, RPC throughput, screen frames per second, power draw, whether
  GPIO power stays on at the desktop.

---

- PlatformIO 專案與自訂分割表（架構文件 §6）。
- Wi-Fi station，帳密來自本機、已被 git 忽略的 secrets 檔（第 4 階段已改為設定頁）。
- Expansion 協定用戶端：握手、速率協商、heartbeat、Status 回應、重新連線。
- HTTP 靜態檔案＋WebSocket 轉送，`hello`／`status` 與橋接程式相同。
- 量測：最高穩定速率、RPC 吞吐量、每秒畫面數、耗電、停在主畫面時 GPIO 是否持續供電。

**Done when / 完成條件:** the unchanged web app works over Wi-Fi with no USB connected to either device.
/ 不改網頁，就能在兩台裝置都不接 USB 的情況下透過 Wi-Fi 使用。

**Status / 狀態:** done. Verified with no USB on either device (screen, keys, files, LED); measurements in
[ARCHITECTURE.md](ARCHITECTURE.md) §4. They found and fixed an upload bug (transmit buffer overflow) and
raised the default baud rate to 921600. / 完成。兩台都不接 USB 時驗證通過（畫面、按鍵、檔案、LED）；量測結果
見 ARCHITECTURE.md §4。量測中發現並修正上傳問題（傳送緩衝溢出），預設速率提高到 921600。

## Phase 4 — Setup and security / 設定與安全

- Setup access point and captive setup page (network selection, password, hostname, HTTP port — default 80).
- Password login, session tokens, single active controller, logout/takeover.
- mDNS hostname.

---

- 設定用熱點與設定頁（選網路、密碼、主機名稱、HTTP 埠，預設 80）。
- 密碼登入、session token、同時只有一個控制者、登出／接手。
- mDNS 主機名稱。

**Done when / 完成條件:** a freshly flashed board can be set up from a phone, and nothing works without
logging in. / 新燒錄的板子可以用手機完成設定，未登入時無法操作任何功能。

**Status / 狀態:** done. Setup access point with its password on the Flipper's screen, NVS settings, login,
phone layout, switchable client / access point mode. Verified on real devices: first setup of a board with
erased NVS from a phone; login page before the remote; network scan; switching to access point mode and back
to a home network; takeover between two clients; logout; throttled wrong passwords; the setup access point
with login and remote use while the saved network is down, and rejoining it once it is back.

完成。設定熱點（密碼顯示在 Flipper 螢幕）、NVS 設定、登入、手機版面、可切換 client／熱點模式。已在實機驗證：
清除 NVS 的板子用手機完成首次設定、進遙控頁前先要求登入、網路掃描、切到熱點模式再切回家用網路、兩個用戶端
互相接手、登出、密碼錯誤節流、已存網路斷線時在設定熱點登入遙控，以及網路恢復後自動連回。

## Extras before Phase 5 / 第 5 階段前的加值功能

- Keypad lock: state pushed by the Flipper (desktop status subscription), **Unlock** (RPC, Back x3 as a
  fallback), optional unlock before key presses. Checked on a real device over the Wi-Fi board and the USB
  bridge (`web/test/lock_live.mjs`, both unlock paths; Back presses right after locking are ignored).
- TV view for casting the screen with Chrome's *Cast tab*, and a one-click **Cast** button (Presentation
  API, secure contexts only); both checked on a real Cast device. Other casting
  ways are compared in [ARCHITECTURE.md](ARCHITECTURE.md) §9.
- `web/test/dev_proxy.mjs`: try web changes against the board without flashing.
- Viewer mode: a controller that is taken over keeps watching (screen and TV view live, controls disabled,
  **Take control**); the most recent viewer is promoted when the controller leaves. Firmware 0.4.0, bridge
  0.2.0; `web/test/viewer_live.mjs`. Checked on a real device over the Wi-Fi board and the USB bridge: a
  page and its TV view stayed live while another client drove the Flipper, and got control back after it.

---

- 按鍵鎖：由 Flipper 主動推送狀態（訂閱 desktop status）、**Unlock**（RPC，退而求其次用 Back×3）、可選的按鍵前
  自動解鎖。已經由 Wi-Fi 板與 USB 橋接在實機驗證（`web/test/lock_live.mjs`，兩種解鎖方式；剛上鎖時按的 Back 會被忽略）。
- 用 Chrome「投放分頁」投放畫面的 TV view，以及一鍵 **Cast** 按鈕（Presentation API，限安全環境）；都已在實際 Cast 裝置上驗證。其他投放方式的比較見
  [ARCHITECTURE.md](ARCHITECTURE.md) §9。
- `web/test/dev_proxy.mjs`：不必燒錄就能拿板子試網頁修改。
- 觀看者模式：被接手的控制者繼續觀看（畫面與 TV view 照常更新、控制項停用、提供 **Take control**）；控制者離開時
  最近的觀看者會被升級。韌體 0.4.0、橋接 0.2.0；`web/test/viewer_live.mjs`。已經由 Wi-Fi 板與 USB 橋接在實機驗證：
  其他用戶端操作 Flipper 時，頁面與 TV view 持續更新，對方結束後頁面取回控制權。

## Phase 5 — Updates over Wi-Fi / 透過 Wi-Fi 更新

- Firmware OTA into the inactive A/B slot, with rollback.
- Web asset upload to the `assets` partition.
- `deploy` script: build → upload web assets and/or firmware over the network.

---

- 韌體 OTA 寫入未使用的 A/B 槽，並支援 rollback。
- 網頁資源上傳到 `assets` 分割區。
- `deploy` 腳本：建置 → 透過網路上傳網頁資源及／或韌體。

**Done when / 完成條件:** a web-app change reaches the board with one command; a deliberately broken
firmware rolls back automatically. / 一個指令就能把網頁修改部署到板子；故意燒錄壞掉的韌體會自動 rollback。

**Status / 狀態: done.** Firmware 0.5.x (`/api/ota/*`, rollback after 90 s without confirmation, sessions kept
over the restart), an **Updates** card on the settings page, and `tools/deploy.mjs`. Checked on the real board
with no USB connected: `deploy.mjs --web` (about 10 s), `deploy.mjs --firmware` in both directions
(web_a → web_b → web_a, about 45 s each, confirmed), and `deploy.mjs --broken-test` (the image that never
confirms itself ran about 90 s, then the board went back to the previous slot by itself). Wrong login, wrong
file, wrong size and wrong SHA-256 are refused without a restart. Details in
[ARCHITECTURE.md](ARCHITECTURE.md) §6.

**完成。** 韌體 0.5.x（`/api/ota/*`、90 秒內未確認就 rollback、重開時保留登入）、設定頁的 **Updates** 區，以及
`tools/deploy.mjs`。已在不接 USB 的實機上驗證：`deploy.mjs --web`（約 10 秒）、雙向的 `deploy.mjs --firmware`
（web_a → web_b → web_a，各約 45 秒，皆已確認）、`deploy.mjs --broken-test`（永遠不確認的映像跑約 90 秒後，板子自動回到
先前的槽）。未登入、錯誤檔案、大小不符與 SHA-256 不符都會被拒絕，且不會重開。細節見 [ARCHITECTURE.md](ARCHITECTURE.md) §6。

## Phase 6 — Dual boot (optional) / 雙開機（可選）

- Place a second firmware in the `other` slot; boot switch from the web app.
- Return path: BOOT-button-at-reset detection, or a small patch for the other firmware.

---

- 在 `other` 槽放第二個韌體；從網頁切換開機。
- 切回方式：重開時偵測 BOOT 鈕，或替另一個韌體加一個小修改。

**Done when / 完成條件:** both firmwares can be switched back and forth without USB.
/ 不接 USB 也能在兩個韌體之間來回切換。

## Phase 7 — Public release / 公開發布

- License, contribution notes, screenshots.
- CI: build firmware and helper FAP, run codec tests.
- Release artifacts: first-flash image, OTA image, FAP, web bundle.
- Bilingual user guide: first flash, setup, updating, troubleshooting.

---

- 授權、貢獻說明、截圖。
- CI：建置韌體與輔助 App、執行編解碼器測試。
- 發布檔案：首次燒錄映像、OTA 映像、FAP、網頁包。
- 中英對照的使用說明：首次燒錄、設定、更新、疑難排解。

## Risks / 風險

| Risk / 風險 | Mitigation / 因應 |
|---|---|
| UART throughput too low for a smooth screen / UART 吞吐量不足以流暢顯示畫面 | Raise baud rate; drop frames; send only changed frames / 提高速率、丟棄過時畫面、只送有變化的畫面 |
| Needed CLI commands refused inside the helper / 需要的 CLI 指令在輔助 App 中被拒絕 | Implement those functions directly in the helper / 在輔助 App 內直接實作 |
| LED state reset when the helper exits / 輔助 App 結束時 LED 被重設 | Offer only timed or "until next command" LED effects / 只提供定時或「直到下一個指令」的 LED 效果 |
| Flipper firmware updates change RPC or SDK / Flipper 韌體更新改變 RPC 或 SDK | Pin versions; capability detection; CI against new SDKs / 鎖定版本、能力偵測、在 CI 測試新 SDK |
| Firmware larger than its slot / 韌體超過分割區大小 | Measure in Phase 3; adjust partition table before release / 第 3 階段量測，發布前調整分割表 |
