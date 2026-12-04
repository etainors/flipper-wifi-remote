# flipper-wifi-remote

Control a Flipper Zero from a web browser over Wi-Fi, using the official Wi-Fi Dev Board (ESP32-S2) as an
expansion module — no USB cable to a computer required.

用官方 Wi-Fi 開發板（ESP32-S2）當作擴充模組，透過 Wi-Fi 從瀏覽器遙控 Flipper Zero，不需要用 USB 接電腦。

> **Status / 狀態:** Planning. No working code yet. / 規劃階段，尚無可用程式。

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
