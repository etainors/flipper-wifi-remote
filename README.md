# flipper-wifi-remote

Control a Flipper Zero from a web browser over Wi-Fi, using the official Wi-Fi Dev Board (ESP32-S2) as an
expansion module — no USB cable to a computer required.

用官方 Wi-Fi 開發板（ESP32-S2）當作擴充模組，透過 Wi-Fi 從瀏覽器遙控 Flipper Zero，不需要用 USB 接電腦。

> **Status / 狀態:** Phases 1–2 done: the web app works over USB through the desktop bridge, and the helper
> app runs CLI commands without a text CLI. The Wi-Fi board firmware is not written yet.
> / 第 1–2 階段完成：網頁可透過桌面橋接程式以 USB 使用，輔助 App 可在沒有文字 CLI 時執行 CLI 指令。
> Wi-Fi 板韌體尚未開始。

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
and uploads files, runs CLI commands and reboots the Flipper. Only one browser controls the Flipper at a time;
a newer one takes over and the older one shows a **Take control** button.

選項：`--http-port`、`--bind`（預設 `127.0.0.1`）、`--port <序列埠裝置>`。
網頁可以鏡像畫面、送按鍵（滑鼠或鍵盤；按住 0.5 秒為長按）、瀏覽／下載／上傳檔案、執行 CLI 指令、重開機。
同時只有一個瀏覽器能控制 Flipper；新的連線會接手，舊的頁面會顯示 **Take control** 按鈕。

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

## Documents / 文件

- [Architecture / 架構](docs/ARCHITECTURE.md)
- [Development plan / 開發計劃](docs/ROADMAP.md)
- [Protocol / 通訊協定](docs/PROTOCOL.md)

## Planned layout / 預計目錄結構

```
web/          Static web app (RPC client, UI)            靜態網頁（RPC 用戶端、介面）
firmware/     ESP32-S2 firmware (PlatformIO)              ESP32-S2 韌體
bridge/       Desktop USB bridge (Python)                 桌面 USB 橋接程式
helper-fap/   Flipper helper app for CLI commands (ufbt)  執行 CLI 指令的 Flipper 輔助 App
docs/         Design documents                            設計文件
```

## Disclaimer / 聲明

This is an unofficial community project and is not affiliated with Flipper Devices Inc.
"Flipper Zero" is a trademark of its respective owner.

本專案為非官方社群專案，與 Flipper Devices Inc. 無關。「Flipper Zero」為其所有者之商標。

## License / 授權

[MIT](LICENSE)
