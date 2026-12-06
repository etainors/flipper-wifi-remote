# flipper-wifi-remote

Control a Flipper Zero from a web browser over Wi-Fi, using the official Wi-Fi Dev Board (ESP32-S2) as an
expansion module — no USB cable to a computer required.

用官方 Wi-Fi 開發板（ESP32-S2）當作擴充模組，透過 Wi-Fi 從瀏覽器遙控 Flipper Zero，不需要用 USB 接電腦。

![The remote in a desktop browser (mock data) / 桌面瀏覽器中的遙控頁（模擬資料）](docs/img/remote-desktop.png)

**Get started / 開始使用：** follow the **[user guide](docs/GUIDE.md)**: flash the board once over USB, set it
up from a phone, then everything (updates included) goes over Wi-Fi. Release files are on the
[Releases](../../releases) page.
/ 照 **[使用指南](docs/GUIDE.md)**：用 USB 燒錄板子一次、用手機設定，之後所有事（包括更新）都走 Wi-Fi。
發布檔案在 [Releases](../../releases) 頁面。

> **Status / 狀態:** all planned phases are done: web app over USB, helper app, Wi-Fi board firmware with setup
> page and login, updates over Wi-Fi with rollback, built-in Wi-Fi tools, CI and release files. See the
> [development plan](docs/ROADMAP.md).
> / 所有規劃的階段都已完成：USB 網頁、輔助 App、含設定頁與登入的 Wi-Fi 板韌體、可 rollback 的 Wi-Fi 更新、
> 內建 Wi-Fi 工具、CI 與發布檔案。見[開發計劃](docs/ROADMAP.md)。

## Idea / 構想

- The Wi-Fi board plugs into the Flipper's GPIO header, joins your Wi-Fi network and serves a web page.
- The board talks to the Flipper through the official **Expansion Module protocol**, which carries the
  Flipper's protobuf **RPC** over UART: live screen, buttons, storage, apps.
- The same web app also runs against a small **desktop bridge** over USB, so both setups share one code base.
- An optional **helper app** on the Flipper runs CLI commands (LED, vibration, …) that RPC does not cover.

---

- Wi-Fi 板插在 Flipper 的 GPIO 排針上，連上你的 Wi-Fi 網路並提供網頁。
- 板子透過官方的 **Expansion Module 協定**與 Flipper 溝通，在 UART 上傳送 Flipper 的 protobuf **RPC**：
  即時畫面、按鍵、檔案、App。
- 同一份網頁也能接到透過 USB 運作的**桌面橋接程式**，兩種用法共用同一份程式碼。
- Flipper 上可選裝的**輔助 App** 負責執行 RPC 沒有涵蓋的 CLI 指令（LED、震動等）。

## Quick start over USB / USB 快速開始

Requirements: Python 3.9+ (standard library only), a Flipper Zero on official firmware 1.5.x connected by USB,
and no other program using its serial port (qFlipper, a terminal, …).

需求：Python 3.9 以上（只用標準函式庫）、以 USB 連接且使用官方韌體 1.5.x 的 Flipper Zero，
而且沒有其他程式（qFlipper、終端機等）正在使用它的序列埠。

```bash
python3 bridge/flipper_bridge.py            # then open http://127.0.0.1:8080/
```

Options: `--http-port`, `--bind` (default `127.0.0.1`), `--port <serial device>`.
The page mirrors the screen, sends buttons (click or keyboard; hold 0.5 s for a long press), browses, downloads
and uploads files, runs CLI commands and reboots the Flipper. It shows whether the keypad is locked and can
unlock it. **TV view** opens the screen alone in a tab; cast that tab to a TV with Chrome (right-click →
Cast…), or press **Cast** (on `127.0.0.1` or HTTPS pages) and pick the device. Only one browser controls the Flipper at a time;
a newer one takes over and the older one becomes a **viewer**: it keeps showing the screen (and feeding the TV
view) with its controls disabled, and offers **Take control**. When the controller leaves, the most recent
viewer gets control back automatically.

選項：`--http-port`、`--bind`（預設 `127.0.0.1`）、`--port <序列埠裝置>`。
網頁可以鏡像畫面、送按鍵（滑鼠或鍵盤；按住 0.5 秒為長按）、瀏覽／下載／上傳檔案、執行 CLI 指令、重開機，
也會顯示按鍵是否鎖定並可解鎖。**TV view** 會在分頁裡只顯示螢幕，用 Chrome 把該分頁投放到電視（右鍵 → 投放…），或按 **Cast**（`127.0.0.1` 或 HTTPS 頁面）直接選裝置。
同時只有一個瀏覽器能控制 Flipper；新的連線會接手，舊的頁面變成**觀看者**：繼續顯示畫面（也繼續供應 TV view），
但控制項停用，並提供 **Take control** 按鈕。控制者離開時，最近的觀看者會自動取回控制權。

### Helper mode / 輔助模式

The Wi-Fi board has no text CLI, so there the web app runs CLI commands through the helper app
([helper-fap/](helper-fap/README.md)). To try that path over USB:

Wi-Fi 板沒有文字 CLI，所以網頁要透過輔助 App（[helper-fap/](helper-fap/README.md)）執行 CLI 指令。
要用 USB 試這條路徑：

```bash
helper-fap/build.sh                          # needs ufbt; bundles the FAP with the web app / 需要 ufbt
python3 bridge/flipper_bridge.py --cli helper
```

Then open the **Device** tab and press **Install / update** once. CLI commands, the LED and vibration now go
through the helper; they only work while the Flipper shows the desktop (no other app open).

接著打開 **Device** 分頁，按一次 **Install / update**。之後 CLI 指令、LED 與震動都經由輔助 App；
只有在 Flipper 停在主畫面（沒有其他 App 開著）時才能用。

Tests / 測試：

```bash
node --test web/test/                       # unit tests (Node 22+) / 單元測試
node web/test/live_smoke.mjs                # end-to-end against a running bridge and a real Flipper / 實機端對端測試
node web/test/helper_live.mjs --matrix      # helper app, bridge started with --cli helper / 輔助 App 實機測試
```

## Wi-Fi board / Wi-Fi 板

Users: the [user guide](docs/GUIDE.md) covers the first flash from the release files (esptool or a web
flasher), the setup, updates and recovery. Developers flash from source over USB with PlatformIO in
`firmware/` (hold BOOT, press RESET, release BOOT). It writes slot A and resets the boot selection
(`boot_app0.bin` at 0xe000), so it also works as a recovery after Wi-Fi updates; settings in NVS are kept:

一般使用者：[使用指南](docs/GUIDE.md)說明如何用發布檔案第一次燒錄（esptool 或網頁燒錄工具）、設定、更新與救援。
開發者從原始碼用 USB 燒錄，在 `firmware/` 用 PlatformIO（按住 BOOT、按一下 RESET、放開 BOOT）。它寫入 A 槽並重設開機選擇
（0xe000 的 `boot_app0.bin`），所以在 Wi-Fi 更新之後也能當作救援方式；NVS 裡的設定會保留：

```bash
cd firmware
pio run -t upload        # firmware / 韌體
pio run -t uploadfs      # web app / 網頁
```

After that, every update goes over Wi-Fi (see [Updates over Wi-Fi](#updates-over-wi-fi--透過-wi-fi-更新)).

之後所有更新都走 Wi-Fi（見下方「透過 Wi-Fi 更新」）。

First setup / 首次設定:

1. Plug the board into the Flipper and press RESET on the board. With no saved network it opens a setup
   access point; its name (`FLIPPER-SETUP-XXXX`) and password appear on the **Flipper's screen**. Any Flipper
   key closes that screen; a short press on the board's BOOT button shows it again.
2. Join that network with a phone. The setup page opens by itself, or open `http://192.168.4.1/`.
3. Pick your network (2.4 GHz only), enter its password, choose an **admin password** (there is no default),
   and keep or change the hostname and port. Save: the board restarts and joins your network.
4. Back on your network, open `http://flipper.local/` (or the hostname you chose) and log in.

---

1. 把板子插上 Flipper，按板子的 RESET。沒有已存網路時會開設定熱點，名稱（`FLIPPER-SETUP-XXXX`）
   與密碼顯示在 **Flipper 螢幕**上。按 Flipper 任一鍵可關閉該畫面，短按板子的 BOOT 鈕可再顯示。
2. 用手機連上該熱點，設定頁會自動跳出，或開啟 `http://192.168.4.1/`。
3. 選擇你的網路（只支援 2.4 GHz）、輸入密碼、設定**管理密碼**（沒有預設密碼），主機名稱與埠可沿用或修改。
   儲存後板子會重開並連上你的網路。
4. 回到你的網路，開啟 `http://flipper.local/`（或你設定的主機名稱）並登入。

Later: **Settings** (top right of the remote) changes the same settings; **Log out** ends the session. If the
saved network stays unreachable, the setup access point comes back by itself. Forgot the admin password? Hold
BOOT for 5 seconds to erase all settings.

No network around? In **Settings** choose **Board's own Wi-Fi**: the board opens its own password-protected
network; join it and open `http://192.168.4.1/`. Switch back the same way. When the saved network is down,
you can also log in on the setup access point and use the remote there.

之後：遙控頁右上角的 **Settings** 可修改同樣的設定，**Log out** 登出。已存網路一直連不上時，設定熱點會自動
再出現。忘記管理密碼時，按住 BOOT 5 秒即可清除所有設定。

附近沒有網路？在 **Settings** 選 **Board's own Wi-Fi**，板子會開自己的加密網路；連上後開啟
`http://192.168.4.1/`。用同樣方式可切回。已存網路斷線時，也可以在設定熱點上登入並使用遙控。

## Updates over Wi-Fi / 透過 Wi-Fi 更新

From the repository, one command builds and deploys (Node.js 22+ and PlatformIO; set `PIO` if `pio` is not on
your `PATH`):

在 repo 根目錄一個指令就能建置並部署（需要 Node.js 22 以上與 PlatformIO；`pio` 不在 `PATH` 時設定 `PIO`）：

```bash
node tools/deploy.mjs --login        # first time: asks for the admin password / 第一次：詢問管理密碼
node tools/deploy.mjs --web          # web app only, no restart / 只更新網頁，不重開
node tools/deploy.mjs --firmware     # firmware only / 只更新韌體
node tools/deploy.mjs                # both / 兩者
node tools/deploy.mjs --status       # firmware version and slots / 韌體版本與槽位
```

- `--host http://name.local[:port]` or `FWR_HOST` picks another board (default `http://flipper.local`).
  The session token is kept outside the repository in `~/.fwr-bench-token` (or `FWR_TOKEN_FILE`); the password
  is never stored.
- Firmware goes to the slot that is not running. The new firmware has to confirm itself (Wi-Fi up and the
  web server running for 10 s); if it does not within 90 s, the board restarts and goes back to the previous
  firmware by itself. `--broken-test` checks exactly that with a build that never confirms itself.
- The same uploads are on the **Settings** page under **Updates** (pick `firmware.bin` or `littlefs.bin`),
  which also shows the firmware version and the running slot.
- If something goes wrong anyway, a USB flash as above always works.

---

- `--host http://name.local[:port]` 或 `FWR_HOST` 指定其他板子（預設 `http://flipper.local`）。登入 token
  存在 repo 外的 `~/.fwr-bench-token`（或 `FWR_TOKEN_FILE`），密碼不會被儲存。
- 韌體寫到沒在執行的槽。新韌體必須確認自己正常（Wi-Fi 連上且網頁伺服器運作 10 秒）；90 秒內沒確認的話，
  板子會重開並自動回到先前的韌體。`--broken-test` 用一個永遠不確認的版本實際驗證這件事。
- **Settings** 頁的 **Updates** 區也能上傳同樣的檔案（選 `firmware.bin` 或 `littlefs.bin`），並顯示韌體版本與執行中的槽位。
- 萬一出了問題，照上面用 USB 燒錄一定可以救回。

## Wi-Fi tools / Wi-Fi 工具

Turn on **Wi-Fi tools** in **Settings** and reload the remote: a **Wi-Fi** tab appears with Networks, Monitor,
Find, LAN and Tools (scans, monitor mode with pcap, fox hunt, motion sensing, LAN sweeps, port scan, device
names, diagnostics). They only listen: the board never sends deauthentication or other raw Wi-Fi frames and
never stores key handshakes. Tools that need the radio take the board off your network for the time you choose
(the page says so first) and the board comes back by itself.

**Use them only on networks and devices you own or have permission to test.** Scanning other people's
networks or devices may be illegal where you live.

在 **Settings** 開啟 **Wi-Fi tools** 並重新載入遙控頁，就會出現 **Wi-Fi** 分頁，內有 Networks、Monitor、Find、LAN、Tools
（掃描、可下載 pcap 的監聽模式、訊號尋找、動態偵測、區網掃描、連接埠掃描、裝置名稱、網路診斷）。這些工具只收不送：
板子絕不發送 deauth 或其他原始 Wi-Fi 封包，也不儲存金鑰握手。需要無線電的工具會讓板子在你選的時間內離開網路
（網頁會先提醒），結束後板子會自己接回。

**只在你擁有或已獲授權測試的網路與裝置上使用。** 掃描他人的網路或裝置在你所在的地區可能違法。

## Documents / 文件

- [User guide / 使用指南](docs/GUIDE.md)
- [Architecture / 架構](docs/ARCHITECTURE.md)
- [Development plan / 開發計劃](docs/ROADMAP.md)
- [Protocol / 通訊協定](docs/PROTOCOL.md)
- [Contributing / 參與貢獻](CONTRIBUTING.md) · [Security / 安全性](SECURITY.md) ·
  [Third-party licenses / 第三方授權](THIRD_PARTY.md)

## Layout / 目錄結構

```
web/          Static web app (RPC client, UI)            靜態網頁（RPC 用戶端、介面）
firmware/     ESP32-S2 firmware (PlatformIO)              ESP32-S2 韌體
bridge/       Desktop USB bridge (Python)                 桌面 USB 橋接程式
helper-fap/   Flipper helper app for CLI commands (ufbt)  執行 CLI 指令的 Flipper 輔助 App
tools/        deploy.mjs (Wi-Fi update), release.mjs (release files), build_oui.mjs
              透過 Wi-Fi 更新、產生發布檔案、產生廠牌表
docs/         User guide and design documents             使用指南與設計文件
LICENSES/     License texts of bundled components         內含元件的授權全文
.github/      CI (tests, builds, draft releases)          CI（測試、建置、發布草稿）
```

## Disclaimer / 聲明

This is an unofficial community project and is not affiliated with Flipper Devices Inc.
"Flipper Zero" is a trademark of its respective owner.

本專案為非官方社群專案，與 Flipper Devices Inc. 無關。「Flipper Zero」為其所有者之商標。

## License / 授權

[MIT](LICENSE). Release binaries also contain third-party components under their own licenses (LGPL
libraries in the firmware, the GPL Flipper SDK in the helper app); see [THIRD_PARTY.md](THIRD_PARTY.md).

[MIT](LICENSE)。發布的執行檔另含依其各自授權的第三方元件（韌體中的 LGPL 函式庫、輔助 App 使用的 GPL Flipper SDK），
見 [THIRD_PARTY.md](THIRD_PARTY.md)。
