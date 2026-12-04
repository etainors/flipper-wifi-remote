# Remote Helper (helper FAP) / 輔助 App

A small Flipper app that runs CLI command lines for the web app when the backend has no text CLI
(the Wi-Fi board's Expansion RPC session). It has no screen of its own: the display keeps showing the desktop.
The protocol is in [docs/PROTOCOL.md](../docs/PROTOCOL.md) §3, the test results in
[docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) §3.5.

一個小型 Flipper App：後端沒有文字 CLI 時（Wi-Fi 板的 Expansion RPC 工作階段），由它替網頁執行 CLI 指令。
它沒有自己的畫面，螢幕會繼續顯示主畫面。協定見 [docs/PROTOCOL.md](../docs/PROTOCOL.md) §3，
實測結果見 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) §3.5。

## Build / 建置

Requires [ufbt](https://github.com/flipperdevices/flipperzero-ufbt) with the SDK of the target firmware
(official 1.5.x, API 88.x).

需要 [ufbt](https://github.com/flipperdevices/flipperzero-ufbt) 與目標韌體的 SDK（官方 1.5.x，API 88.x）。

```bash
helper-fap/build.sh      # builds dist/fwr_helper.fap and copies it to web/helper/
```

## Install / 安裝

Open the web app → **Device** tab → **Install / update**. It writes the bundled FAP to
`/ext/apps/Tools/fwr_helper.fap` through RPC storage, so no USB connection to qFlipper is needed.
`ufbt launch` also works during development.

開啟網頁 → **Device** 分頁 → **Install / update**。網頁會透過 RPC 檔案寫入，把附帶的 FAP 寫到
`/ext/apps/Tools/fwr_helper.fap`，不需要 qFlipper。開發時也可以用 `ufbt launch`。

## How it works / 運作方式

- Started by RPC **app start** with the argument `RPC`; that is the only way an app receives its RPC context.
  Requests arrive via RPC **app data exchange**, answers go back the same way.
- Runs one private CLI shell (`cli_shell_alloc` on a `pipe_alloc` pipe, with the system command registry
  from `RECORD_CLI`), types the line into it and returns what it prints until the next prompt.
- `led` and `vibro` are refused by the shell while any app runs (this one included). The helper then does
  the same thing directly through the notification service.
- Exits after an RPC **app exit**, when the RPC session closes, on `loader close`, or after 10 s without a
  request. The web app exits it 1.5 s after the last command so the loader is free again.

---

- 由 RPC **app start** 帶參數 `RPC` 啟動；App 只有這樣才拿得到 RPC context。請求經由 RPC **app data exchange**
  送進來，回覆也走同一條路。
- 執行一個私有的 CLI shell（`cli_shell_alloc`，搭配 `pipe_alloc` 建立的 pipe，以及 `RECORD_CLI` 的系統指令表），
  把指令打進去，回傳到下一個提示字元前的輸出。
- 任何 App 執行時（包括它自己），shell 都會拒絕 `led` 與 `vibro`；這時輔助 App 改用通知服務直接做同樣的事。
- 收到 RPC **app exit**、RPC 工作階段結束、`loader close`，或 10 秒沒有請求時結束。網頁會在最後一個指令後
  1.5 秒讓它結束，好釋放 loader。
