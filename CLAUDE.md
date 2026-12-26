# anthotype

可以自架在 Cloudflare 上的開源修圖軟體，目標是取代 Lightroom。以 PWA 提供，電腦和手機都要能用。

## Agent 流程

- **Issue**：放在 GitHub Issues。開、讀、認領 issue 的做法見 `docs/agents/issue-tracker.md`。
- **Label**：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`，意思見 `docs/agents/issue-tracker.md`。
- **詞彙與決定**：用詞照 `GLOSSARY.md`，難以回頭的決定在 `docs/adr/`。
- **檢查**：改完就跑 `pnpm check`，push 前要通過 `pnpm verify`。
- **分支與 PR**：單一 issue 一個分支一個 PR，整份 spec 一個 PR。不直接推 `main`，由使用者合併。
- **語言**：issue、PR、文件用繁體中文；程式碼註解、commit 訊息、README 用英文。
- **授權**：專案用 MIT。加入依賴前先確認授權，GPL、AGPL 的程式碼不能放進來。

## 開發環境

全新的 Linux 容器先跑 `pnpm setup:dev`，可以重複執行。它需要 rustup、Node 22.18 以上和 pnpm，其他工具會自己裝。沒有顯示卡也能跑，圖由軟體算。

| 指令                                    | 用途                                                   |
| --------------------------------------- | ------------------------------------------------------ |
| `pnpm check`                            | 型別、lint、格式、單元測試、Rust 測試                  |
| `pnpm verify`                           | `check` 加上 build 和瀏覽器測試，WebGPU 和 WebGL2 都跑 |
| `pnpm fix`                              | 自動修正格式                                           |
| `pnpm dev`                              | 開發伺服器                                             |
| `pnpm test:browser <檔名>`              | 只跑某個瀏覽器測試，可加 `--project webgl2`            |
| `cargo test -p anthotype-engine <名稱>` | 只跑某個 Rust 測試                                     |

## 程式碼位置

- `crates/frame`：解碼器和引擎共用的型別、錯誤代碼。
- `crates/engine`：引擎和 WGSL 著色器。不依賴瀏覽器，也不讀檔案。
- `crates/cli`：命令列工具 `anthotype`。
- `crates/web-*`：給網頁用的 WebAssembly 介面。
- `web`：測試頁和瀏覽器測試。

## 除錯

1. 先用命令列重現，不用開瀏覽器：`cargo run -q -p anthotype -- render --chart --out out/a.png`。所有子指令和參數看 `--help`。
2. 用 `cargo run -q -p anthotype -- compare <圖A> <圖B>` 比較。超過門檻時回傳非零代碼，並寫出差異圖的路徑。
3. 只有瀏覽器會出錯時，用 `pnpm debug:browser --backend webgl2`，截圖、console 訊息和狀態 JSON 在 `out/debug-browser/`。
4. 錯誤都有固定代碼和發生的步驟，清單在 `crates/frame/src/error.rs`。

輸出檔放 `out/`，不會進 git。

## 測試規則

- 測試跟功能放在同一個 PR。先寫會失敗的測試，再寫功能。
- 標準答案來自合成樣本產生時的數值或數學公式，不拿程式目前的輸出當答案。
- 修 bug 先寫能重現問題的測試。
- 解碼和算圖用 Rust 測試，介面以瀏覽器測試為主，只有較複雜的邏輯另外寫單元測試。
- 瀏覽器測試用 `window.__anthotype` 等狀態，不等固定秒數。
- 色差門檻寫在測試裡，並說明為什麼選這個值。

## 測試樣本

- 一般測試只用 repo 裡的合成樣本，不用網路。
- 公開的真實照片只用 CC0。
- 私人照片和由它產生的圖片不放進 repo、issue、PR 或 CI。
