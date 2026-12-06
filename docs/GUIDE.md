# User guide / 使用指南

From a fresh Wi-Fi Dev Board to controlling your Flipper Zero from a phone or computer.

從一塊全新的 Wi-Fi 開發板，到用手機或電腦遙控你的 Flipper Zero。

- [1. What you need / 需要什麼](#1-what-you-need--需要什麼)
- [2. Get the files / 取得檔案](#2-get-the-files--取得檔案)
- [3. First flash over USB / 第一次用 USB 燒錄](#3-first-flash-over-usb--第一次用-usb-燒錄)
- [4. Flipper Expansion setting / Flipper 的 Expansion 設定](#4-flipper-expansion-setting--flipper-的-expansion-設定)
- [5. First setup from a phone / 用手機做首次設定](#5-first-setup-from-a-phone--用手機做首次設定)
- [6. Logging in and using the remote / 登入與使用遙控](#6-logging-in-and-using-the-remote--登入與使用遙控)
- [7. Installing the helper app / 安裝輔助 App](#7-installing-the-helper-app--安裝輔助-app)
- [8. Updating / 更新](#8-updating--更新)
- [9. USB bridge (no Wi-Fi board) / USB 橋接（不需 Wi-Fi 板）](#9-usb-bridge-no-wi-fi-board--usb-橋接不需-wi-fi-板)
- [10. Troubleshooting and recovery / 疑難排解與救援](#10-troubleshooting-and-recovery--疑難排解與救援)
- [11. Known limitations / 已知限制](#11-known-limitations--已知限制)
- [12. Building from source / 從原始碼建置](#12-building-from-source--從原始碼建置)

## 1. What you need / 需要什麼

- A **Flipper Zero** on official firmware **1.5.x** (other firmware is untested).
- The official **Flipper Zero Wi-Fi Dev Board v1** (ESP32-S2). Other ESP32-S2 boards are not supported.
- A **USB-C data cable** and a computer (macOS, Linux or Windows) for the first flash only.
- A **2.4 GHz Wi-Fi network**, or none: the board can open its own network.
- A phone or computer with a current browser (Chrome, Edge, Safari or Firefox).

---

- 使用官方韌體 **1.5.x** 的 **Flipper Zero**（其他韌體未測試）。
- 官方 **Flipper Zero Wi-Fi Dev Board v1**（ESP32-S2）。不支援其他 ESP32-S2 板子。
- 只有第一次燒錄需要：一條 **USB-C 傳輸線**與一台電腦（macOS、Linux 或 Windows）。
- 一個 **2.4 GHz Wi-Fi 網路**；沒有也可以，板子能自己開網路。
- 一支手機或一台電腦，裝有新版瀏覽器（Chrome、Edge、Safari 或 Firefox）。

## 2. Get the files / 取得檔案

Download the files of the latest version from the repository's **Releases** page:

| File / 檔案 | What it is / 內容 |
|---|---|
| `flipper-wifi-remote-<version>-first-flash.bin` | Everything in one image for the first USB flash (written at `0x0`) / 第一次 USB 燒錄用的完整映像（寫在 `0x0`） |
| `flipper-wifi-remote-<version>-firmware.bin` | Firmware update / 韌體更新檔 |
| `flipper-wifi-remote-<version>-littlefs.bin` | Web app update / 網頁更新檔 |
| `…-bootloader.bin`, `…-partitions.bin`, `…-boot_app0.bin` | Parts for a USB recovery that keeps settings (§10) / 保留設定的 USB 救援用（§10） |
| `fwr_helper-<version>.fap` | Helper app for the Flipper (also built into the web app) / Flipper 輔助 App（網頁內也有附） |
| `FLASHING.txt`, `SHA256SUMS` | Flash commands and checksums / 燒錄指令與檢查碼 |
| `…-third-party-sources.tar.gz` | Source of bundled libraries ([THIRD_PARTY.md](../THIRD_PARTY.md)) / 內含函式庫的原始碼 |

Check the downloads against `SHA256SUMS`: / 用 `SHA256SUMS` 檢查下載的檔案：

```bash
shasum -a 256 -c SHA256SUMS --ignore-missing     # macOS
sha256sum -c SHA256SUMS --ignore-missing         # Linux
```

On Windows: `Get-FileHash <file>` in PowerShell, then compare with the line in `SHA256SUMS`.
To build the same files yourself, see §12. / Windows：在 PowerShell 執行 `Get-FileHash <檔案>`，再和
`SHA256SUMS` 裡的那一行比對。要自己建出相同的檔案，見 §12。

## 3. First flash over USB / 第一次用 USB 燒錄

The first flash erases the board, including its factory firmware. / 第一次燒錄會清除整塊板子，包括原廠韌體。

1. Take the board off the Flipper and connect it to the computer with the USB-C cable.
2. Put it in **download mode**: hold **BOOT**, press and release **RESET**, then release **BOOT**. A new serial
   port appears (`/dev/cu.usbmodem…` on macOS, `/dev/ttyACM…` on Linux, `COM…` on Windows).
3. Write the image with **one** of these:
   - **esptool** (Python): `pip install esptool`, then

     ```bash
     esptool --chip esp32s2 write-flash 0x0 flipper-wifi-remote-<version>-first-flash.bin
     ```

     (esptool 4.x: `esptool.py --chip esp32s2 write_flash 0x0 …`; add `-p <port>` if it picks the wrong port.)
   - **A web flasher** in Chrome or Edge, such as Espressif's
     [esptool-js](https://espressif.github.io/esptool-js/): connect, add the file at address `0x0`, program.
4. The board does not restart by itself after flashing in download mode. Unplug the USB cable, plug the board
   into the Flipper's GPIO header and press **RESET** on the board.

---

1. 把板子從 Flipper 拔下，用 USB-C 線接到電腦。
2. 進入**下載模式**：按住 **BOOT**，按一下 **RESET** 再放開，最後放開 **BOOT**。電腦會出現新的序列埠
   （macOS 為 `/dev/cu.usbmodem…`、Linux 為 `/dev/ttyACM…`、Windows 為 `COM…`）。
3. 用下列**其中一種**方式寫入映像：
   - **esptool**（Python）：`pip install esptool`，然後執行上面的指令。
     （esptool 4.x 寫成 `esptool.py --chip esp32s2 write_flash 0x0 …`；選錯序列埠時加 `-p <序列埠>`。）
   - Chrome 或 Edge 中的**網頁燒錄工具**，例如 Espressif 的 [esptool-js](https://espressif.github.io/esptool-js/)：
     連線、把檔案加在位址 `0x0`、燒錄。
4. 在下載模式燒錄完，板子不會自己重開。拔掉 USB 線，把板子插上 Flipper 的 GPIO 排針，
   再按板子上的 **RESET**。

## 4. Flipper Expansion setting / Flipper 的 Expansion 設定

On the Flipper open **Settings → Expansion Modules** and set **Listen UART** to **USART** (pins 13 and 14).
The board talks to the Flipper through this official Expansion Module protocol; with **None** the remote
shows the Flipper as disconnected. Apps that use the GPIO UART themselves (for example the USB-UART bridge)
pause the link while they run; the board reconnects afterwards.

在 Flipper 上打開 **Settings → Expansion Modules**，把 **Listen UART** 設為 **USART**（13、14 腳）。
板子透過這個官方的 Expansion Module 協定和 Flipper 溝通；設成 **None** 時，遙控頁會顯示 Flipper 未連線。
會自己使用 GPIO UART 的 App（例如 USB-UART Bridge）執行期間連線會暫停，結束後板子會自動重連。

## 5. First setup from a phone / 用手機做首次設定

1. With no saved network, the board opens a **setup access point**. Its name (`FLIPPER-SETUP-XXXX`) and a
   random password appear on the **Flipper's screen**, so only someone holding the Flipper can join. The
   board LED blinks yellow slowly. Any Flipper key closes that screen; a short press on the board's **BOOT**
   button shows it again.
2. Join that network with a phone. The setup page opens by itself; if not, open `http://192.168.4.1/`.
3. Choose the **Connection**:
   - **Join a Wi-Fi network**: pick your network (2.4 GHz only) and enter its password.
   - **Board's own Wi-Fi**: the board opens its own WPA2 network (name and password of your choice); the remote
     is then at `http://192.168.4.1/` and phones joined to it have no internet.
4. Choose an **admin password** (8–64 characters; there is no default). Keep or change the **hostname**
   (default `flipper`) and **port** (default 80). **Save**: the board restarts and joins the network; its LED
   blinks blue, then shows green for 3 seconds.

---

1. 沒有已存網路時，板子會開**設定熱點**。名稱（`FLIPPER-SETUP-XXXX`）與隨機密碼顯示在 **Flipper 螢幕**上，
   只有拿著 Flipper 的人能連上。板子的 LED 會慢慢閃黃燈。按 Flipper 任一鍵可關閉該畫面，短按板子的 **BOOT**
   鈕可再顯示。
2. 用手機連上該熱點，設定頁會自動跳出；沒有的話開啟 `http://192.168.4.1/`。
3. 選擇 **Connection**：
   - **Join a Wi-Fi network**：選你的網路（只支援 2.4 GHz）並輸入密碼。
   - **Board's own Wi-Fi**：板子自己開 WPA2 網路（名稱與密碼自訂）；遙控頁在 `http://192.168.4.1/`，
     連上的手機不會有網際網路。
4. 設定**管理密碼**（8–64 字元，沒有預設密碼），主機名稱（預設 `flipper`）與埠（預設 80）可沿用或修改。
   按 **Save**：板子重開並連上網路，LED 先閃藍燈，再亮綠燈 3 秒。

## 6. Logging in and using the remote / 登入與使用遙控

Back on your network, open `http://flipper.local/` (or `http://<hostname>.local:<port>/`) and log in with the
admin password. If `.local` names do not resolve on your device (some Android phones, Windows without
Bonjour), use the board's IP address from your router's device list.

回到你的網路，開啟 `http://flipper.local/`（或 `http://<主機名稱>.local:<埠>/`），用管理密碼登入。如果你的裝置
無法解析 `.local` 名稱（部分 Android 手機、沒有 Bonjour 的 Windows），改用路由器裝置清單裡板子的 IP 位址。

<img src="img/remote-phone.png" width="260" align="right" alt="The remote on a phone (mock data) / 手機上的遙控頁（模擬資料）">

- **Screen and keys:** the screen updates live; click the keys or use the keyboard (arrows, Enter or Space = OK,
  Backspace or Esc = Back); hold 0.5 s for a long press. The header shows whether the keypad is locked;
  **Unlock** unlocks it.
- **Files, CLI, Device:** browse, upload and download files on the SD card; run CLI commands, set the LED and
  vibrate (these need the helper app, §7); reboot.
- **TV view** opens the screen alone in a tab you can cast with Chrome (right-click → Cast…).
- **Several browsers:** one controls, the others become **viewers** that keep showing the screen; **Take
  control** switches. When the controller leaves, the most recent viewer gets control back.
- **Settings** (top right) changes the network, password, hostname and port, installs updates (§8) and
  switches the **Wi-Fi tools** on. **Log out** ends the session.
- **Wi-Fi tools** (off by default) add a Wi-Fi tab: network scans, monitor mode with pcap download, signal
  finding, LAN sweeps, port scan, device names, diagnostics. They only listen and never transmit attack
  frames. **Use them only on networks and devices you own or are authorized to test.**

---

- **畫面與按鍵：** 畫面即時更新；點按鍵或用鍵盤（方向鍵、Enter 或空白鍵＝OK、Backspace 或 Esc＝Back），按住 0.5 秒為長按。
  標題列顯示按鍵是否鎖定，**Unlock** 可解鎖。
- **Files、CLI、Device：** 瀏覽、上傳、下載 SD 卡上的檔案；執行 CLI 指令、設定 LED、震動（需要輔助 App，§7）；重開機。
- **TV view** 在分頁裡只顯示螢幕，可用 Chrome 投放（右鍵 → 投放…）。
- **多個瀏覽器：** 一個控制，其他成為**觀看者**並繼續顯示畫面；按 **Take control** 切換。控制者離開時，最近的觀看者自動取回控制權。
- 右上角 **Settings** 可修改網路、密碼、主機名稱與埠，安裝更新（§8），以及開啟 **Wi-Fi tools**。**Log out** 登出。
- **Wi-Fi tools**（預設關閉）會多出 Wi-Fi 分頁：網路掃描、可下載 pcap 的監聽模式、訊號尋找、區網掃描、連接埠掃描、
  裝置名稱、網路診斷。這些工具只收不送，絕不發送攻擊用的封包。**只在你擁有或已獲授權測試的網路與裝置上使用。**

## 7. Installing the helper app / 安裝輔助 App

The Wi-Fi board has no text CLI, so CLI commands, the LED and vibration go through a small helper app on the
Flipper. Open the **Device** tab and press **Install / update** once: the web app writes it to
`/ext/apps/Tools/fwr_helper.fap` (an SD card is required). It starts by itself when needed and only works while
the Flipper shows the desktop (no other app open). To install by hand, copy `fwr_helper-<version>.fap` to that
path with qFlipper.

Wi-Fi 板沒有文字 CLI，所以 CLI 指令、LED 與震動要透過 Flipper 上的小型輔助 App。打開 **Device** 分頁，按一次
**Install / update**：網頁會把它寫到 `/ext/apps/Tools/fwr_helper.fap`（需要 SD 卡）。需要時會自動啟動，只有在
Flipper 停在主畫面（沒有其他 App 開著）時才能用。要手動安裝，用 qFlipper 把 `fwr_helper-<版本>.fap` 複製到該路徑。

## 8. Updating / 更新

After the first flash, updates go over Wi-Fi; settings are kept.

- **Settings page:** **Settings → Updates** shows the version and the running slot. Pick
  `…-firmware.bin` (firmware) or `…-littlefs.bin` (web app) and upload. The web app is replaced without a
  restart (reload the page). New firmware goes to the slot that is not running; the board restarts into it
  and the new firmware must confirm itself within 90 seconds, otherwise the board goes back to the previous
  firmware by itself.
- **From a clone of this repository** (Node.js 22+ and PlatformIO), build and upload in one step:

  ```bash
  node tools/deploy.mjs --login        # once: asks for the admin password (not stored)
  node tools/deploy.mjs --web          # web app only
  node tools/deploy.mjs --firmware     # firmware only
  node tools/deploy.mjs --status       # version and slots
  ```

  `--host http://name.local[:port]` picks another board. The login token is kept in `~/.fwr-bench-token`.

---

第一次燒錄之後，更新都走 Wi-Fi，設定會保留。

- **設定頁：** **Settings → Updates** 顯示版本與執行中的槽位。選 `…-firmware.bin`（韌體）或 `…-littlefs.bin`（網頁）
  上傳。網頁直接替換、不重開（重新載入頁面即可）。新韌體寫到沒在執行的槽，板子重開進新韌體；新韌體必須在 90 秒內
  確認自己正常，否則板子會自動回到先前的韌體。
- **從這個 repo 的副本**（Node.js 22 以上與 PlatformIO）一步建置並上傳，指令如上。`--host http://name.local[:port]`
  指定其他板子，登入 token 存在 `~/.fwr-bench-token`。

## 9. USB bridge (no Wi-Fi board) / USB 橋接（不需 Wi-Fi 板）

The same web app runs on a computer with the Flipper on USB. Requirements: Python 3.9+ (standard library only),
macOS or Linux, and no other program using the Flipper's serial port (qFlipper, a terminal, …).

同一份網頁也能在電腦上透過 USB 使用。需求：Python 3.9 以上（只用標準函式庫）、macOS 或 Linux，而且沒有其他程式
（qFlipper、終端機等）正在使用 Flipper 的序列埠。

```bash
python3 bridge/flipper_bridge.py            # open http://127.0.0.1:8080/
```

Options: `--http-port`, `--bind` (default `127.0.0.1`; there is no login over USB, so keep it local), `--port
<serial device>`, `--cli helper` (use the helper app instead of the USB CLI). On `127.0.0.1` the **Cast**
button can cast the TV view directly.

選項：`--http-port`、`--bind`（預設 `127.0.0.1`；USB 模式沒有登入，請只在本機使用）、`--port <序列埠裝置>`、
`--cli helper`（改用輔助 App 而不是 USB CLI）。在 `127.0.0.1` 上可以用 **Cast** 按鈕直接投放 TV view。

## 10. Troubleshooting and recovery / 疑難排解與救援

| Problem / 問題 | What to do / 處理方式 |
|---|---|
| No serial port appears / 沒有出現序列埠 | Use a data cable (not charge-only); repeat the BOOT/RESET sequence. / 換傳輸線（不是只能充電的線），重做 BOOT/RESET 步驟。 |
| No setup screen on the Flipper / Flipper 沒顯示設定畫面 | Check §4 (Listen UART = USART); press RESET on the board; short-press BOOT. / 檢查 §4；按板子的 RESET；短按 BOOT。 |
| Remote shows **flipper** red / 遙控頁的 **flipper** 顯示紅色 | Expansion setting (§4); close apps that use the GPIO UART; replug the board. / 檢查 §4、關閉使用 GPIO UART 的 App、重插板子。 |
| `flipper.local` does not open / 打不開 `flipper.local` | Use the IP address (§6); make sure phone and board are on the same network. / 改用 IP（§6），確認手機和板子在同一個網路。 |
| Saved network gone / 已存網路不見了 | After about 3 minutes offline the board restarts; if the network is still down the setup access point returns, where you can log in, use the remote or change the network. / 離線約 3 分鐘後板子會重開；網路仍不通時會回到設定熱點，可在那裡登入、遙控或改網路。 |
| Forgot the admin password / 忘記管理密碼 | Hold **BOOT** for 5 seconds: all settings are erased, then set up again (§5). / 按住 **BOOT** 5 秒清除所有設定，再重新設定（§5）。 |
| Helper commands fail / 輔助 App 指令失敗 | Go back to the Flipper desktop (close other apps); unlock the keypad; reinstall (§7). / 回到 Flipper 主畫面、解鎖、重新安裝（§7）。 |
| Board LED red blinking at start / 開機時 LED 閃紅燈 | It restarted after a crash, watchdog or brownout; the **Device** tab shows the last log. / 當機、看門狗或電壓不足後重開；**Device** 分頁可看重開前的紀錄。 |
| Update failed or board unreachable / 更新失敗或連不上板子 | Wait 2 minutes (automatic rollback), then reflash over USB as below. / 等 2 分鐘（自動 rollback），仍不行就照下面用 USB 重新燒錄。 |

**USB recovery / USB 救援.** A USB flash always works, whatever is on the board. Download mode as in §3, then:

USB 燒錄一定能救回，不論板子上是什麼。照 §3 進入下載模式，然後：

- **Keep settings** (network, admin password) — write the parts, not the full image:
  / **保留設定**（網路、管理密碼）：寫入各個部分，而不是完整映像：

  ```bash
  esptool --chip esp32s2 write-flash \
    0x1000 flipper-wifi-remote-<version>-bootloader.bin \
    0x8000 flipper-wifi-remote-<version>-partitions.bin \
    0xe000 flipper-wifi-remote-<version>-boot_app0.bin \
    0x10000 flipper-wifi-remote-<version>-firmware.bin \
    0x3b0000 flipper-wifi-remote-<version>-littlefs.bin
  ```

  `boot_app0` resets the boot selection to slot A, so this also undoes any Wi-Fi update.
  / `boot_app0` 把開機選擇重設為 A 槽，所以也能還原任何 Wi-Fi 更新。
- **Start from scratch** — write `…-first-flash.bin` at `0x0` as in §3 (erases settings).
  / **完全重來**：照 §3 把 `…-first-flash.bin` 寫在 `0x0`（會清除設定）。

Flash layout / Flash 配置：bootloader `0x1000`, partition table `0x8000`, NVS (settings) `0x9000`, OTA data
`0xe000`, firmware slot A `0x10000`, slot B `0x120000`, reserved `0x230000`, web app `0x3b0000`
([firmware/partitions.csv](../firmware/partitions.csv)).

## 11. Known limitations / 已知限制

- **No HTTPS** on the board: use it on networks you trust. The admin password protects every function, but
  traffic on the local network is not encrypted. / 板子**沒有 HTTPS**：請在可信任的網路使用。管理密碼保護所有功能，
  但區網內的流量沒有加密。
- **2.4 GHz only.** / **只支援 2.4 GHz。**
- **Screen rate:** about 18 fps at most over the Expansion UART (921600 baud); file transfers about 40 KB/s.
  / **畫面更新率**：經 Expansion UART（921600 baud）最多約 18 fps；檔案傳輸約 40 KB/s。
- **Battery:** the board draws power from the Flipper; with the board connected and idle the Flipper's battery
  lasts about a day. / **電池**：板子由 Flipper 供電；板子連線閒置時，Flipper 電池約可用一天。
- **Helper-based features** (CLI, LED, vibration) need the desktop with no other app open.
  / **透過輔助 App 的功能**（CLI、LED、震動）需要停在主畫面、沒有其他 App 開著。
- **Sound:** the Flipper's speaker cannot be heard through the remote. / **聲音**：遙控頁聽不到 Flipper 喇叭的聲音。
- **Cast button** only on secure pages (`127.0.0.1` with the USB bridge); on the board's `http://` page use
  Chrome's own Cast menu on the TV view. / **Cast 按鈕**只在安全頁面（USB 橋接的 `127.0.0.1`）出現；在板子的
  `http://` 頁面請對 TV view 用 Chrome 自己的投放選單。
- **USB bridge:** macOS and Linux only. / **USB 橋接**：只支援 macOS 與 Linux。
- **Wi-Fi tools** that need the radio take the board off your network for the time you choose (the page says
  so first). / 需要無線電的 **Wi-Fi 工具**會讓板子在你選的時間內離開網路（網頁會先提醒）。
- No code signing: anyone with the admin password can install modified firmware of this project.
  / 沒有程式碼簽章：知道管理密碼的人可以安裝修改過的本專案韌體。

## 12. Building from source / 從原始碼建置

Requirements: Node.js 22+, PlatformIO Core 6.2.0, and ufbt 0.2.6 with the official Flipper SDK 1.5.1. The
versions CI uses are in [.github/workflows/ci.yml](../.github/workflows/ci.yml).

需求：Node.js 22 以上、PlatformIO Core 6.2.0，以及 ufbt 0.2.6 搭配官方 Flipper SDK 1.5.1。CI 使用的版本見
[.github/workflows/ci.yml](../.github/workflows/ci.yml)。

```bash
pip install platformio==6.2.0 ufbt==0.2.6
ufbt update --url https://update.flipperzero.one/builds/firmware/1.5.1/flipper-z-f7-sdk-1.5.1.zip
node --test web/test/                 # unit tests / 單元測試
node tools/release.mjs                # everything into dist/ with SHA256SUMS / 全部輸出到 dist/
```

The build is reproducible: the same commit gives the same `SHA256SUMS` on any computer and in CI, so you can
check a release against your own build. For development, `cd firmware && pio run -t upload` (firmware) and
`pio run -t uploadfs` (web app) flash over USB; `tools/deploy.mjs` updates over Wi-Fi.

建置結果可重現：同一個 commit 在任何電腦與 CI 上都會得到相同的 `SHA256SUMS`，所以你可以用自己的建置結果核對發布檔案。
開發時可在 `firmware/` 用 `pio run -t upload`（韌體）與 `pio run -t uploadfs`（網頁）透過 USB 燒錄；
`tools/deploy.mjs` 透過 Wi-Fi 更新。
