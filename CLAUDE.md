# anthotype

可以自架在 Cloudflare 上的開源修圖軟體，目標是取代 Lightroom。以 PWA 提供，電腦和手機都要能用。

## Agent 流程

- **流程**：照 `clarify-scope`、`write-issue`、`build-ticket`、`build-spec` 技能，這裡只寫這個專案的事。沒有指名技能、直接要求實作時也一樣。
- **路線圖**：要做的事和粗略順序在 `docs/roadmap.md`。輪到的項目才開 spec，做完一項就更新它。
- **Issue**：放在 GitHub Issues，見 `docs/agents/issue-tracker.md`。
- **不穩的測試**：開始新的 spec 前，先用 `pnpm flaky` 看清單，回報給使用者並建議先修哪幾個，另外開 PR 修。清單是空的就直接開始。見 `docs/agents/flaky-tests.md`。
- **Label**：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`，和追不穩測試的 `flaky`，意思見 `docs/agents/issue-tracker.md`。
- **詞彙與決定**：用詞照 `GLOSSARY.md`，難以回頭的決定在 `docs/adr/`。
- **技術選型**：用什麼套件、怎麼處理錯誤和測試，見 `docs/tech-stack.md`。加套件前先看。
- **介面樣式**：顏色、尺寸、元件和圖示照 `docs/design-system.md`。改畫面前先看。
- **檢查**：push 前要通過 `pnpm check`，和這次新寫的、正在修的瀏覽器測試（`pnpm test:browser <檔名> -g <名稱>`）。整套的 `pnpm verify` 由 CI 跑，因為在本機要 11 分鐘以上，CI 分給好幾台同時跑，5 到 7 分鐘就好。
- **專案的限制**：不直接推 `main`，由使用者合併。合併後會自動部署到使用者放照片的 Cloudflare，所以每個 PR 都要能直接部署，資料庫的變更要能套用在已經有照片的圖庫上。
- **語言**：issue、PR、文件用繁體中文；程式碼註解、commit 訊息、README 用英文。
- **授權**：專案用 MIT。加入依賴前先確認授權，GPL、AGPL 的程式碼不能放進來。

## 開發環境

全新的 Linux 容器先跑 `pnpm setup:dev`，可以重複執行。它需要 rustup、Node 22.18 以上和 pnpm，其他工具會自己裝。沒有顯示卡也能跑，圖由軟體算。

| 指令                                    | 用途                                                   |
| --------------------------------------- | ------------------------------------------------------ |
| `pnpm check`                            | 型別、lint、格式、單元測試、Worker 測試、Rust 測試。跟 `main` 比沒有改到 Rust，或同樣的內容在這台電腦通過過，就略過 Rust，加 `--rust` 就一定跑 |
| `pnpm verify`                           | `check` 加上 build 和瀏覽器測試，WebGPU 和 WebGL2 都跑。平常由 CI 跑，CI 不能用時才在本機跑 |
| `pnpm fix`                              | 自動修正格式                                           |
| `pnpm dev`                              | 開發伺服器，沒有 Worker，修圖頁在 `/edit-page`         |
| `pnpm dev:cloud`                         | 在本機跑 Worker、D1、R2 和網頁，不用 Cloudflare 帳號，網址是 `http://localhost:8787`，設定碼會印出來。改了畫面不會存進離線的快取，要試離線、安裝和更新時加 `--offline` |
| `pnpm dev:fill`                         | 把兩萬兩千張假照片、縮圖、預覽圖和 150 本相簿放進 `pnpm dev:cloud` 的圖庫，沒有原檔可以下載，只會改這台電腦上的檔案。`--photos <張數>` 和 `--albums <幾本>` 改數量，已經有照片時要加 `--replace` |
| `pnpm test:browser <檔名>`              | 只跑某個瀏覽器測試，可加 `--project webgl2`、`phone`、`desktop`。同時只能跑一個，後面的會等前面的跑完。要連跑好幾次時用 `--repeat-each <次數>` |
| `pnpm measure:scrolling` | 印出兩萬兩千張照片時捲動有多順，和換過濾條件要多久，不是測試，不會自動跑 |
| `pnpm measure:lightroom` | 印出讀一萬張照片的假目錄檔要多久，不是測試。`--photos <張數>` 改數量 |
| `pnpm diagnostics` | 查線上的網站記下了什麼，`--from 2h --device phone` 這樣指定時間和裝置。只讀不寫，要先設定 token，見 `docs/agents/diagnostics.md` |
| `pnpm flaky` | 列出開著的 `flaky` issue，和最近 14 天在 CI 發生幾次 |
| `cargo test -p anthotype-engine <名稱>` | 只跑某個 Rust 測試                                     |
| `worker/node_modules/.bin/vitest run --root worker <檔名>` | 只跑某個 Worker 測試 |

## 程式碼位置

- `crates/frame`：解碼器和引擎共用的型別、色彩計算、錯誤代碼。
- `crates/engine`：引擎和 WGSL 著色器。不依賴瀏覽器，也不讀檔案。
- `crates/export`：用引擎把照片一塊一塊算完，寫成 JPEG，加上拍攝資料。
- `crates/photo`：看內容判斷是哪種檔案再打開。JPG、TIFF、PNG 和 WebP 在這裡解碼並讀色彩描述檔，RAW 交給 `crates/raw`。AVIF 由瀏覽器解碼（`web/src/avif.ts`），這裡只讀尺寸和拍攝資料。HEIC 由 `crates/heic` 解碼。做法見 `docs/tech-stack.md` 的「一般圖檔」。
- `crates/heic`：用 heic-rs 打開 HEIC。和 `crates/photo` 分開，解碼器才不會放進大家都要下載的檔案。
- `crates/raw`：把 RAW 檔變成引擎要的資料，用 rawler 解碼，再補上它沒讀的 DNG 欄位。
- `crates/samples`：產生合成的 RAW 和一般圖檔。
- `crates/cli`：命令列工具 `anthotype`。
- `crates/web-*`：給網頁用的 WebAssembly 介面，分成引擎、解碼器、HEIC 解碼器和雜湊。`web-photo` 是兩個解碼器共用的部分。HEIC 的那個用到才下載（`web/src/heic.ts`）。
- `web/index.html`：登入後的圖庫頁，不能載入引擎或解碼器。`web/src/library` 管清單、排版、縮圖、過濾、選取和垃圾桶，`web/src/ui/library` 是畫面，`web/src/import` 匯入和上傳，`web/src/ui/import` 是它的畫面，`web/src/cloud` 呼叫 API，`web/src/ui/login` 是登入畫面。`web/src/library/edit-session.ts` 從圖庫打開照片來修，按了「修圖」才載入。`viewer.ts` 管放大看時看哪一個檔案，`develop.ts` 做還沒有的預覽圖。`file-looks.ts` 決定圖庫顯示哪一個檔案修過的樣子，`log-out.ts` 是登出，`earlier.ts` 帶入以前修過的照片。做法見 `docs/tech-stack.md` 的「圖庫頁」和「匯入和備份」。
- `worker`：Cloudflare Worker，API 在 `src`，資料表的變更在 `migrations`，設定在 `wrangler.jsonc`。部署步驟見 `docs/deploy.md`，由 `scripts/deploy.ts` 執行。`scripts/setup-cloudflare.sh` 帶使用者做完第一次的設定，要能在 macOS 的 bash 3.2 執行。
- `shared`：網頁和 Worker 共用的錯誤代碼、`Result`、API 型別和合併照片的規則。`testing` 產生大量的假資料，以及帶 EXIF 的 JPEG、TIFF、HEIC。
- `web/src/device`：存在裝置上的照片和步驟，圖庫和修圖頁共用，`kept.ts` 決定哪些原檔可以清掉，做法見 `docs/tech-stack.md` 的「修圖」。`web/src/copies.ts` 是 OPFS 裡放原檔的目錄，匯入也用它。
- `web/src/lightroom`：從 Lightroom Classic 匯入，讀目錄檔、決定哪些要傳、從使用者的資料夾一次放幾個進匯入的佇列，`turn.ts` 補上只在 Lightroom 轉過的方向，做法見 `docs/tech-stack.md` 的「從 Lightroom 匯入」。格式在 `shared/lightroom.ts`，畫面在 `web/src/ui/import/Lightroom*.tsx`。
- `web/src/sync`：把步驟送到雲端、接別台的步驟，做法見 `docs/tech-stack.md` 的「步驟的同步」。API 的格式和合併規則在 `shared/edits.ts`。
- `web/src/outbox`：把旗標、星等、刪除和救回送到雲端，還沒送到之前蓋在清單上，做法見 `docs/tech-stack.md` 的「標記的同步」。
- `web/src/albums`：相簿的清單、封面和張數、搜尋，還有建立、改名稱、刪除、放進和移出，用 `web/src/outbox` 送到雲端，做法見 `docs/tech-stack.md` 的「相簿」。格式在 `shared/albums.ts`。
- `web/src/diagnostics`：診斷紀錄，記下做過的事並送到 Worker 的 log，做法見 `docs/tech-stack.md` 的「診斷紀錄」。格式在 `shared/diagnostics.ts`，查詢在 `scripts/diagnostics.ts`。`web/src/diagnostics.ts` 是「複製診斷資訊」的內容。
- `web/src/offline`：service worker、檢查和更新版本、強制重設、安裝，圖庫和 GitHub Pages 的修圖頁共用，做法見 `docs/tech-stack.md` 的「離線和換新版」。檔案清單由 `web/offline-build.ts` 產生。
- `web/edit-page.html`：不經過圖庫的修圖頁，在 GitHub Pages 是首頁（`pnpm build:pages`），有圖庫時只給測試用。`src/start-editor.ts` 是和圖庫共用的啟動步驟，`src/editor.ts` 管狀態和引擎，`src/export.ts` 管匯出的流程，`src/ui` 是 React 元件和手勢，`src/testing` 是單元測試用的假引擎、假手指和假時鐘。

## 除錯

`anthotype` 是命令列工具，用 `cargo run -q -p anthotype -- <子指令>` 執行，參數看 `--help`。

使用者回報線上的網站有問題時，先用 `pnpm diagnostics` 查那段時間的紀錄，做法見 `docs/agents/diagnostics.md`。

1. 先用命令列重現，不用開瀏覽器：`inspect <檔案>` 印出解碼結果，`render <檔案> --params <json> --out out/a.png` 算圖。
2. 顏色不對時，加 `--dump-stages out/stages`，每個處理步驟會各存一份 `.npy` 和 `.png`。用 `compare-stage` 逐步比較兩次的結果，第一個不同的步驟就是出錯的地方。
3. 用 `compare <圖A> <圖B>` 比較兩張圖。超過門檻時回傳非零代碼，並寫出差異圖的路徑。
4. 只有瀏覽器會出錯時，用 `pnpm debug:browser --backend webgl2 --file <檔案>`，截圖、console 訊息和狀態 JSON 在 `out/debug-browser/`。
5. 使用者貼來診斷資訊時，存成檔案，用 `pnpm debug:browser --diagnostics <json> --file <同款相機的檔案>` 套用同樣的後端和參數。
6. 錯誤都有固定代碼和發生的步驟，清單在 `crates/frame/src/error.rs`。

輸出檔放 `out/`，不會進 git。

## 測試規則

- 測試跟功能放在同一個 PR。先寫會失敗的測試，再寫功能。
- 標準答案來自合成樣本產生時的數值或數學公式，不拿程式目前的輸出當答案。
- 修 bug 先寫能重現問題的測試。
- 大部分的行為在單元測試測，越上層的測試越少，因為上層又慢又不穩：

  | 層 | 測什麼 | 上限 |
  | --- | --- | --- |
  | 單元測試（最多） | 所有判斷和計算：重試、合併照片、復原步驟、裁切。解碼和算圖用 Rust 測試 | 不限個數，要快 |
  | Worker 測試（中等） | API 加上本機的 D1 和 R2 | 每個 API 的正常和錯誤情況 |
  | 瀏覽器測試（最少） | 主要流程，以及只有瀏覽器才有的事：檔案儲存、多分頁、觸控、版面、顯示卡、passkey | 次數寫在 `scripts/browser-tests.ts` |

  1. 每個行為在最低、測得到的那一層測一次，上層不重複測。
  2. 錯誤情況在單元測試測。瀏覽器只確認錯誤訊息會顯示出來。
  3. 單元測試測不到時，先把邏輯從瀏覽器功能拆開，不能直接改寫成瀏覽器測試。
  4. 瀏覽器測試超過上限，檢查就不通過，要先整理才能再加。上限只能調低，要調高得先問使用者。
  5. 不穩的測試要找出原因或往下層搬，不能靠加長等待。CI 會重試一次並記到 `flaky` issue，那只是不擋路，不算修好，見 `docs/agents/flaky-tests.md`。
  6. 瀏覽器測試預設只用電腦大小跑一次。只適用於手機的標 `@phone`，操作或畫面真的不同的才標 `@both`，兩種都跑。
- Worker 用 Vitest 測試，放 `worker/tests`。需要 Worker 的畫面測試放 `web/tests/ui/cloud`。
- 瀏覽器測試用 `window.__anthotype`（修圖頁）或 `window.__library`（圖庫）等狀態，不等固定秒數。
- 色差門檻寫在測試裡，並說明為什麼選這個值。

## 測試樣本

- 一般測試只用 `samples/` 裡的合成樣本，不用網路。改了 `crates/samples` 之後，跑 `cargo run -p anthotype -- make-samples samples` 更新。
- 公開的真實照片只用 CC0。
- 公開照片的清單在 `public-samples.json`，記錄網址、授權和雜湊值，照片不進 git。`pnpm samples:report` 會下載並逐張解碼，報告在 `out/public-samples/`。雲端環境連不到 raw.pixls.us 時，從 GitHub Actions 的「Public samples」取得報告。
- 報告列出的失敗或色偏，每種相機開一個 `needs-triage` issue。
- 私人照片放在 repo 外面，用環境變數 `ANTHOTYPE_PRIVATE_SAMPLES` 指到資料夾，測試會逐張解碼。沒設定就略過。
- 私人照片和由它產生的圖片不放進 repo、issue、PR 或 CI。
