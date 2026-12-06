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

## Phase 6 — Built-in Wi-Fi tools / 內建 Wi-Fi 工具

The board has one radio, so tools that listen in monitor mode cannot run while it stays on its network. Instead
of a second firmware, the remote firmware runs such tools itself as short **jobs**: a job that needs the radio
leaves the network, does its work, rejoins by itself and keeps the result for the web page. Receive only:
the firmware never transmits raw 802.11 frames.

- Switch in **Settings** (off by default); every API needs the login.
- Networks: access point scan (active/passive, one channel), lists of access points, stations and hosts
  (select, add, save/load as JSON), channel congestion chart, sighting log as CSV.
- Monitor (leaves the network unless on its home channel): beacons, probe requests, deauth/disassoc frames,
  stations, SAE networks, Pwnagotchi beacons, rogue-AP signs, multi-SSID access points, tracked MACs,
  packet counts per channel, pcap download (EAPOL frames never stored).
- Find: fox hunt for an access point or station, motion sensing from CSI, FTM distance, Remote ID drones.
- LAN: ping and ARP sweeps of the board's own subnet, port scan with read-only service banners, device names
  (mDNS, SSDP/UPnP, NetBIOS) and vendors (IEEE OUI table), Wake-on-LAN.
- Tools: DNS lookup, traceroute, connectivity check, RSSI history of the board's own connection, random MAC
  with restore (not saved), chip temperature in the Device tab.
- Board LED: status light, color and neon from the Device tab; the Flipper's neon runs on both LEDs in
  opposite hues.
- The `other` slot stays reserved for a future second firmware.

---

板子只有一顆無線晶片，監聽模式的工具無法在連著網路時執行。與其做第二個韌體，遙控韌體自己把這類工具做成短暫的
**工作（job）**：需要無線電的工作先離開網路、做完後自己接回，結果留給網頁取用。只收不送：韌體從不發送原始
802.11 封包。

- 在 **Settings** 開啟（預設關閉）；所有 API 都要登入。
- Networks：AP 掃描（主動／被動、指定頻道）、AP／裝置／主機清單（勾選、新增、以 JSON 存檔／載入）、頻道擁擠圖、
  CSV 目擊紀錄。
- Monitor（除非在原本的頻道，否則會暫時離線）：beacon、probe request、deauth／disassoc 封包、裝置、SAE 網路、
  Pwnagotchi beacon、疑似偽 AP、多 SSID 的 AP、追蹤指定 MAC、各頻道封包數、下載 pcap（EAPOL 封包一律不存）。
- Find：AP 或裝置的訊號尋找（fox hunt）、CSI 動態偵測、FTM 測距、Remote ID 無人機。
- LAN：板子所在子網路的 ping 與 ARP 掃描、連接埠掃描與唯讀的服務資訊、裝置名稱（mDNS、SSDP/UPnP、NetBIOS）
  與廠牌（IEEE OUI 表）、Wake-on-LAN。
- Tools：DNS 查詢、traceroute、連線測試、板子本身連線的 RSSI 變化圖、隨機 MAC 與還原（不儲存）、Device 分頁的晶片溫度。
- 板子 LED：狀態燈，Device 分頁可設顏色與霓虹；Flipper 的霓虹同時在兩顆燈上以相反色相執行。
- `other` 槽保留給日後的第二個韌體。

**Done when / 完成條件:** every tool works on the real board, the board comes back by itself after each
offline job, and A/B updates with rollback still work.
/ 每個工具都在實機上可用、每次離線工作後板子都會自己接回，A/B 更新與 rollback 仍然正常。

**Status / 狀態: done.** Firmware 0.6.x, details in [ARCHITECTURE.md](ARCHITECTURE.md) §11 and
[PROTOCOL.md](PROTOCOL.md) §2.5. Checked on the real board: every job, offline monitor jobs (back about 2 s
after the end), three pcap captures in a row, MAC change and restore, and `deploy.mjs --broken-test`. FTM
could only be checked against access points that refuse it (none nearby offers it), and Remote ID decoding
only with test data.

**完成。** 韌體 0.6.x，細節見 [ARCHITECTURE.md](ARCHITECTURE.md) §11 與 [PROTOCOL.md](PROTOCOL.md) §2.5。已在實機
驗證：所有工作、離線的 monitor 工作（結束後約 2 秒接回）、連續三次 pcap 擷取、MAC 變更與還原，以及
`deploy.mjs --broken-test`。FTM 只能對拒絕 FTM 的 AP 測試（附近沒有支援的），Remote ID 解碼只用測試資料驗證。

## Phase 7 — Public release / 公開發布

**Status / 狀態: done.**

- User guide ([GUIDE.md](GUIDE.md)), contribution and security notes, third-party licenses
  ([THIRD_PARTY.md](../THIRD_PARTY.md), [LICENSES/](../LICENSES/)), README screenshot from mock data.
- CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)): web unit tests, firmware and helper FAP
  builds, web assets image, release files as a build artifact; a `v<version>` tag creates a draft release.
  Tool versions and actions are pinned; no secrets.
- Release files from `tools/release.mjs`: first-flash image (one file at `0x0`), OTA firmware, web assets
  image, the parts for a recovery that keeps settings, helper FAP, source of the LGPL libraries, `SHA256SUMS`.
  Reproducible: pinned library versions, build paths mapped out of the ELF and littlefs-python for the assets
  image give byte-identical files from any folder and host.

---

- 使用指南（[GUIDE.md](GUIDE.md)）、貢獻與安全性說明、第三方授權（[THIRD_PARTY.md](../THIRD_PARTY.md)、
  [LICENSES/](../LICENSES/)）、用模擬資料製作的 README 截圖。
- CI：網頁單元測試、韌體與輔助 App 建置、網頁資產映像、發布檔案作為建置產物；推送 `v<版本>` 標籤會建立發布草稿。
  工具與 action 版本都已鎖定，不需任何 secret。
- `tools/release.mjs` 產生發布檔案：首次燒錄映像（寫在 `0x0` 的單一檔案）、OTA 韌體、網頁資產映像、保留設定的救援用
  各部分、輔助 App、LGPL 函式庫原始碼、`SHA256SUMS`。可重現：鎖定函式庫版本、把建置路徑從 ELF 中對應掉、資產映像改用
  littlefs-python，在任何資料夾與主機上都產生逐位元相同的檔案。

## Risks / 風險

| Risk / 風險 | Mitigation / 因應 |
|---|---|
| UART throughput too low for a smooth screen / UART 吞吐量不足以流暢顯示畫面 | Raise baud rate; drop frames; send only changed frames / 提高速率、丟棄過時畫面、只送有變化的畫面 |
| Needed CLI commands refused inside the helper / 需要的 CLI 指令在輔助 App 中被拒絕 | Implement those functions directly in the helper / 在輔助 App 內直接實作 |
| LED state reset when the helper exits / 輔助 App 結束時 LED 被重設 | Offer only timed or "until next command" LED effects / 只提供定時或「直到下一個指令」的 LED 效果 |
| Flipper firmware updates change RPC or SDK / Flipper 韌體更新改變 RPC 或 SDK | Pin versions; capability detection; CI against new SDKs / 鎖定版本、能力偵測、在 CI 測試新 SDK |
| Firmware larger than its slot / 韌體超過分割區大小 | Measure in Phase 3; adjust partition table before release / 第 3 階段量測，發布前調整分割表 |
