# anthotype

可以自架在 Cloudflare 上的開源修圖軟體，目標是取代 Lightroom。以 PWA 提供，電腦和手機都要能用。

## Agent 流程

- **Issue**：放在 GitHub Issues。開、讀、認領 issue 的做法見 `docs/agents/issue-tracker.md`。
- **Label**：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`，意思見 `docs/agents/issue-tracker.md`。
- **詞彙與決定**：用詞照 `GLOSSARY.md`，難以回頭的決定在 `docs/adr/`。兩者都等有內容時才建立。
- **檢查**：還沒有程式碼，指令尚未建立。建立專案骨架時加上 `pnpm check`（型別、lint、單元測試，改完就跑）和 `pnpm verify`（再加 build 和瀏覽器測試，push 前要通過），並更新這一行。
- **分支與 PR**：單一 issue 一個分支一個 PR，整份 spec 一個 PR。不直接推 `main`，由使用者合併。
- **語言**：issue、PR、文件用繁體中文；程式碼註解、commit 訊息、README 用英文。
- **授權**：專案用 MIT。加入依賴前先確認授權，GPL、AGPL 的程式碼不能放進來。
