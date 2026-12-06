# Contributing / 參與貢獻

Thanks for helping. Bug reports, tests on other setups and pull requests are welcome.

感謝你的幫忙。歡迎回報問題、在其他環境測試，以及送 pull request。

## Reporting a problem / 回報問題

Open an issue with: the firmware version (**Settings → Updates** or `node tools/deploy.mjs --status`), the
Flipper firmware version, the browser and device, what you did, and what happened. The **Device** tab shows
board health and the log before the last crash; paste the relevant part.

**Remove personal data first:** network names (SSIDs), IP and MAC addresses, scan results, hostnames and
passwords. Security problems go through [SECURITY.md](SECURITY.md), not public issues.

開 issue 時請附上：韌體版本（**Settings → Updates** 或 `node tools/deploy.mjs --status`）、Flipper 韌體版本、
瀏覽器與裝置、你做了什麼、發生了什麼。**Device** 分頁會顯示板子狀態與上次當機前的紀錄，請貼上相關部分。
**先移除個人資料**：網路名稱（SSID）、IP 與 MAC 位址、掃描結果、主機名稱與密碼。安全性問題請依 [SECURITY.md](SECURITY.md)
回報，不要開公開 issue。

## Pull requests / Pull request

- Keep changes small and focused; one topic per pull request.
- Code, comments and commit messages in English. Larger documents (README, guides, design notes) are
  bilingual English / Traditional Chinese; if you cannot write the Chinese part, say so and it will be added.
- New web features belong in the web app (`web/`); the backends stay thin RPC passthroughs
  ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
- Run `node --test web/test/` and add tests for new logic. CI also builds the firmware, the helper app and
  the release files (`node tools/release.mjs`); keep the firmware within its 1088 KB slot.
- Wi-Fi tools stay **receive-only**: no deauthentication, injection, fake access points or credential
  capture. Pull requests that add them will not be accepted.
- Do not commit secrets, captures or anything from your own network (`git grep` before you push).
- Changes to firmware behaviour should be tested on a real board; say in the pull request what you tested.
- By contributing you agree that your work is released under the [MIT license](LICENSE).

---

- 變更保持小而專一，一個 pull request 一個主題。
- 程式碼、註解與 commit message 用英文。較長的文件（README、指南、設計文件）為英文／繁體中文對照；不會寫中文的話請說明，會有人補上。
- 新的網頁功能放在網頁（`web/`）；後端維持只轉送 RPC（[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）。
- 執行 `node --test web/test/`，新邏輯要加測試。CI 也會建置韌體、輔助 App 與發布檔案（`node tools/release.mjs`）；
  韌體要放得進 1088 KB 的槽。
- Wi-Fi 工具維持**只收不送**：不做 deauth、封包注入、偽基地台或擷取帳密，這類 pull request 不會被接受。
- 不要 commit 密碼、封包擷取檔或任何來自你自己網路的資料（push 前先 `git grep`）。
- 韌體行為的變更要在實際板子上測試，並在 pull request 說明測了什麼。
- 提交貢獻即表示你同意以 [MIT 授權](LICENSE)釋出你的作品。

## Releases (maintainers) / 發布（維護者）

1. Bump `FWR_VERSION` in `firmware/src/version.h`; update the docs if behaviour changed.
2. Push a tag `v<version>`. CI builds the files and creates a **draft** release with `SHA256SUMS`.
3. Optionally rebuild with `node tools/release.mjs` and compare `SHA256SUMS`, then publish the draft.

---

1. 修改 `firmware/src/version.h` 的 `FWR_VERSION`；行為有變時更新文件。
2. 推送標籤 `v<版本>`。CI 會建置檔案，並建立附 `SHA256SUMS` 的**發布草稿**。
3. 可用 `node tools/release.mjs` 自行重建並比對 `SHA256SUMS`，再發布草稿。
