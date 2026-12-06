# Security / 安全性

## Reporting a vulnerability / 回報漏洞

Please report security problems privately through GitHub: **Security → Report a vulnerability** on this
repository. Do not open a public issue. Include the firmware version and steps to reproduce; leave out data
from your own network. Reports are answered on a best-effort basis (this is a volunteer project).

請透過 GitHub 私下回報安全性問題：在本 repo 的 **Security → Report a vulnerability**。不要開公開 issue。
請附上韌體版本與重現步驟，不要附上你自己網路的資料。這是志願者專案，會盡力回覆。

## Design limits / 設計上的限制

The remote gives **full control of the Flipper** (files, apps, CLI). The board protects it with an admin
password (salted PBKDF2, throttled guesses) but has no HTTPS, and firmware updates are not code-signed. Use
it on networks you trust and choose a strong admin password. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §7.

遙控等於**完全控制 Flipper**（檔案、App、CLI）。板子以管理密碼保護（加 salt 的 PBKDF2、猜錯節流），但沒有 HTTPS，
韌體更新也沒有程式碼簽章。請在可信任的網路使用，並設定強度足夠的管理密碼。詳見
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §7。

## Wi-Fi tools / Wi-Fi 工具

The built-in Wi-Fi tools only listen; they never transmit deauthentication or other attack frames and never
store key handshakes. **Use them only on networks and devices you own or are explicitly authorized to
test.** Scanning or monitoring other people's networks may be illegal where you live; you are responsible for
how you use this software.

內建的 Wi-Fi 工具只收不送：絕不發送 deauth 或其他攻擊封包，也不儲存金鑰握手。**只在你擁有或明確獲得授權測試的
網路與裝置上使用。** 掃描或監聽他人的網路在你所在的地區可能違法；如何使用本軟體由你自行負責。
