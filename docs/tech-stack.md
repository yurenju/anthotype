# 技術選型

這份文件記錄用什麼技術、為什麼。還沒做到的部分只寫方向，輪到時再定細節。引擎的選擇見 [ADR 0002](adr/0002-rust-wgpu-engine.md)。

## 選擇的標準

程式主要由 AI agent 寫，所以依序看：

1. **agent 熟悉**：公開範例多、寫法穩定。
2. **agent 能自己驗證**：在雲端容器裡就能測，不用真的 Cloudflare 帳號，錯誤盡量由型別和 lint 抓到。
3. **安全不靠自己寫**：密碼學這類容易出錯的部分用現成套件。

套件能少就少。加新套件前，先看瀏覽器、Node 或 Cloudflare 有沒有內建。

## 總表

| 部分 | 選擇 | 狀態 |
|---|---|---|
| 解碼和引擎 | Rust、rawler、wgpu | 使用中 |
| 建置 | Vite、pnpm | 使用中 |
| 畫面 | React、TypeScript（[ADR 0004](adr/0004-react-ui.md)） | 使用中 |
| 樣式和元件 | CSS Modules、Base UI，規則見[介面樣式](design-system.md) | 使用中 |
| 圖示 | lucide-react | 使用中 |
| 裝置上的資料 | IndexedDB、OPFS（[ADR 0005](adr/0005-indexeddb-working-copy.md)） | 圖庫的清單和匯入使用中，修圖步驟等做到時再用 |
| 錯誤處理 | 自己寫的小型 `Result`（`shared/result.ts`） | 使用中 |
| 後端 | 一個 Cloudflare Worker，API 用 Hono | 使用中 |
| 雲端資料 | D1 直接寫 SQL，原檔放 R2（[ADR 0006](adr/0006-content-hash.md)） | 使用中 |
| 登入 | passkey，用 SimpleWebAuthn 驗證 | 使用中 |
| Rust 的格式和 lint | rustfmt、Clippy | 使用中 |
| TypeScript 的格式和 lint | Oxfmt、Oxlint | 使用中 |
| 測試 | `cargo test`、Node 內建測試、Playwright | 使用中 |
| 後端測試 | Vitest 加上 `@cloudflare/vitest-plugin` | 使用中 |
| 部署 | Wrangler、GitHub Actions，步驟見[部署](deploy.md) | 使用中 |

## 前端

React 只管控制項和版面。拖拉滑桿時由 `Editor` 直接叫引擎重畫，不等 React 更新。

網頁有兩個進入點：`web/index.html` 是圖庫，`web/edit.html` 是修圖頁（`/edit`）。GitHub Pages 只能放檔案，所以用 `pnpm build:pages`，把修圖頁當成首頁，不放圖庫和它的連結。

### 圖庫頁

程式在 `web/src/library`，畫面在 `web/src/ui/library`。使用者最在意速度，所以：

- **清單先畫再更新**：`Library`（`library.ts`）在 React 外面管清單，存在 IndexedDB 的一筆資料裡。再次打開時先畫它，不等登入確認，再拿變動的部分。登入過期時，照片上面會出現登入的對話框。
- **清單用 typed array**：`PhotoList` 一張照片約 38 bytes，兩萬兩千張不到 1 MB，整份讀寫都很快。它不會被修改，有變動就做一份新的，約 1 ms。
- **排版一次算完**：`layout.ts` 只有計算，兩萬兩千張約 3 ms。所以改大小或有新照片時全部重算，再用 `Anchor` 讓最上面的照片留在原位。用手機看最大的縮圖時，總高度約 330 萬 px，離瀏覽器的上限（Firefox 約 1,780 萬）還有五倍。
- **捲動不經過 React**：`Grid`（`grid.ts`）直接管理縮圖的元件，最多 200 個，重複使用。捲得很快或拖年份時只顯示代表色，停下來才載入縮圖，先載入看得到的，再載入附近的。離開畫面的縮圖會取消載入。
- **第一個畫面不等其他東西**：`index.html` 在程式載入前就先要第一批照片。選單、對話框和 passkey 的程式，還有其他批照片，都等第一個畫面的縮圖出現才載入。加新功能時，用 `library.afterFirstScreen` 延後載入。
- **還沒傳完的照片**：用 `library.setLocal()` 放進清單，會和雲端的照片一起排列，並顯示裝置上的縮圖和狀態圖示。
- **打開的照片寫在網址**：`address.ts` 用 `#photo=<編號>`，所以系統的返回鍵可以關掉它。面板也是瀏覽紀錄的一筆，所以返回時先收起面板。圖庫留在後面，關掉時回到同一張並取得 focus。切換照片只取代網址，不增加紀錄。
- **放大看**：`previews.ts` 只載入目前這張和前後各一張的預覽圖，先載入目前這張，其他的取消並釋放。按住方向鍵經過的照片不會發請求。預覽圖解碼完才換掉縮圖。`stage.ts` 直接移動照片，處理縮放和滑動，縮放的計算和修圖頁共用 `view.ts`。
- **還沒傳完的照片**的預覽圖和檔案從匯入的佇列拿（`queued.ts`）。登記後雲端可能給另一個編號，這時網址跟著換。
- **下載原檔**：`download.ts` 先問一次 API 再打開連結，因為登入過期時，連結只會得到一段錯誤。
- **登出會清掉裝置上的清單和快取的縮圖**，其他分頁也一起登出。只用 `Clear-Site-Data: "cache"`，不用 `"storage"`，因為等待上傳的檔案在 OPFS，那是唯一的一份。還有照片沒上傳時會先提醒。

### 匯入和備份

程式在 `web/src/import`，畫面在 `web/src/ui/import`。使用者會因為這裡說「可以拔掉記憶卡了」而清空記憶卡，所以沒有確定的事不能先說。

一個檔案依序經過：

1. **看檔頭**（`scan.worker.ts`、`exif.ts`）：只讀開頭的一小段，找拍攝時間、方向和內嵌的小圖，再問雲端有沒有同名、同大小、同時間的檔案。邊讀邊顯示。
2. **量空間**（`space.worker.ts`）：把一個暫存檔拉長到需要的大小，看瀏覽器給不給，馬上刪掉。不用 `navigator.storage.estimate()`，因為 Chrome 為了隱私固定回報「已用的加 10 GB」，和實際能用的無關。
3. **存到裝置**（`copier.ts`、`save.worker.ts`）：一邊寫進 OPFS 一邊算 SHA-256。`flush()` 之後才寫進 IndexedDB 的佇列（`queue.ts`），寫進佇列才算存好。內容和佇列裡相同的檔案不會再留一份。
4. **做縮圖和預覽圖**（`images.worker.ts`）：JPG 由瀏覽器解碼，TIFF 用 `crates/raw`，RAW 用解碼器和引擎，看起來和修圖頁剛打開時一樣。一次一張，解碼器和引擎到這時候才載入。畫不出來時照樣備份。
5. **上傳**（`uploader.ts`）：登記、縮圖、原檔、預覽圖，一次三個檔案。每做完一步就記下來，重新整理後從那裡接著做。

要遵守的規則：

- **雲端回答 `stored` 之後才刪裝置上的檔案**，而且先記錄再刪。
- **清理只刪佇列裡沒有的檔案**，並用 Web Locks 確定沒有分頁正在複製。
- **一次只有一個分頁上傳**，也用 Web Locks。它關掉後由下一個分頁接手，其他分頁用 `BroadcastChannel` 看到一樣的進度。
- **雲端的問題不算檔案的錯**：離線、每日用量用完時全部等待，間隔越來越長。只有一個檔案一直失敗才標成失敗，其他的繼續。
- **登出不刪佇列**，下次登入後接著傳。

雜湊用 Rust 的 `sha2`（`crates/web-hash`），因為瀏覽器內建的 `crypto.subtle` 不能分段算，大檔案會整個放進記憶體。它和解碼器分開，只有幾十 KB。

已知的限制：不能寫 WebP 的瀏覽器做不出縮圖，因為雲端的縮圖只收 WebP，這時顯示圖示和檔名。HEIC 會備份，但不能顯示。

### 修圖

修圖步驟先寫進 IndexedDB，再同步到 D1，然後到其他裝置。所以換一台裝置，仍然看得到完整的步驟記錄，也能復原和重設。

## 錯誤處理

- **可預期的錯誤用回傳值**：例如格式不支援、空間不足、離線、登入過期、同步衝突。回傳 `Result`，成功時有資料，失敗時有固定的錯誤代碼。
- **程式寫錯才用例外**：在最外層接住，寫進診斷資訊。
- **外部錯誤在邊界轉換**：瀏覽器、IndexedDB、網路和 Rust 的錯誤，一進來就轉成我們的錯誤代碼。
- **每種錯誤都要決定**顯示什麼，以及能不能重試。畫面和 API 共用同一份清單（`shared/errors.ts`），並和 `crates/frame/src/error.rs` 一致。

會回傳 `Result` 的 TypeScript 函式，名稱用 `try` 開頭，例如 `trySave`，讓 lint 能抓到沒處理的結果。

考慮過 Effect。它連非同步和相依管理都有自己的寫法，用了會擴散到整個專案。如果同步的重試和取消變得很複雜，再評估只在那一塊使用。

## 後端

運算都在裝置上（[ADR 0001](adr/0001-edit-on-device.md)），Worker 只負責存檔、同步和確認身分，同時提供網頁和 API。前後端共用的 TypeScript 型別放在 `shared`，那裡不能用瀏覽器或 Worker 專屬的功能。資料表不多，所以不用 ORM。

- **網頁不經過 Worker**：Cloudflare 直接送出檔案，不計次數。`/api/` 開頭的網址一律先到 Worker，打錯也不會拿到網頁。
- **API 的錯誤**：狀態碼 400 以上，內容是 `{ "error": { code, stage, message } }`。`message` 會送到瀏覽器，所以不寫內部細節，細節留在 Worker 的記錄。
- **預設不快取**：API 的回應是 `no-store`，可以快取的自己設定 `Cache-Control`。
- **資料表的變更**：放在 `worker/migrations`，部署時先套用，再換上新的 Worker。中間有一小段時間是舊的 Worker 配新的資料表，所以每次變更都要讓舊版還能用。已經合併的檔案不能再改，要改就加一個新的。
- **狀態 API 不用登入**：`/api/status` 用來確認部署成功，會真的讀寫 D1 和 R2。因為誰都能打開，所以最多一分鐘寫一次，而且寫在固定的位置，回應也不含名稱或錯誤細節。登入壞掉時也要能用它找原因，所以加上登入之後仍然公開。

### 登入

一個部署只有一位擁有者，用 passkey 登入。

1. 部署時填一組隨機產生的「設定碼」，存成 Worker 的密鑰。
2. 第一次打開網站時輸入設定碼，建立第一把 passkey。
3. 建立後關閉註冊，之後只能用 passkey 登入。

要遵守的規則：

- 設定碼沒設定、太短，或還是範例裡的文字時，拒絕註冊。
- 用過的設定碼把雜湊存進 D1，不能再用。這筆紀錄和建立 passkey 要一起成功或一起失敗。
- passkey 全部遺失時，到 Cloudflare 後台換一組新的設定碼重新註冊。這會撤銷所有舊的 passkey 和登入狀態，照片不受影響。
- 設定碼只用表單送出，不放在網址裡。
- 新增裝置的連結很快過期，只能用一次，產生前要再驗證一次 passkey。
- 只接受註冊時的網址。passkey 綁定網域，換網址就要重新註冊。
- Android 同步 app（[#14](https://github.com/yurenju/anthotype/issues/14)）不沿用網頁的登入狀態，另外用可以撤銷的裝置金鑰。
- 離線時不用登入也能修已下載的照片，同步時才需要登入。

做法：

- **預設都要登入**：`worker/src/login/guard.ts` 擋下所有路由，只放行 `PUBLIC_ROUTES`。新的路由不用做任何事就受保護。測試會列出所有註冊的路由，逐一確認沒登入會被拒絕。
- **登入狀態**：cookie 裡放隨機值，D1 只存它的雜湊。60 天沒有使用才過期，使用時最多一天延長一次，所以每個請求通常只多讀一列。
- **其他網站的請求**：cookie 是 `SameSite=Strict`，會改變資料的請求還要檢查 `Origin`。所以不要用 `GET` 改資料。
- **只成功一次**：設定碼、連結和 passkey 的驗證都只能用一次。設定碼和連結由 D1 的限制條件保證，不是先查再寫。
- **限制嘗試次數**：沒登入的人，每個 IP 每分鐘最多開始 10 次。次數記在 D1。
- **登入過期**：網頁用 `web/src/cloud/api.ts` 的 `tryApi` 呼叫 API。遇到 `LOGIN_REQUIRED` 時，它會在目前的畫面上要求登入，成功後把同一個請求再送一次，呼叫的人不用處理。
- **新增裝置的連結**：token 放在 `#` 後面，瀏覽器不會把這段送給伺服器。
- **本機的設定碼**：寫在 `worker/src/login/setup-code.ts`，只有網址是 localhost 時才有效。

考慮過 Cloudflare Access。它不用自己寫登入，但架設時多一個步驟，也要定期重新登入。

### 照片和檔案

API 的型別和使用順序寫在 `shared/library.ts`，哪些檔案算同一張照片寫在 `shared/photos.ts`，網頁和 Worker 用同一份。

- **同一張照片**：檔名去掉副檔名和相機加的部分（例如 `.RAW-01.COVER`）之後相同，而且拍攝時間在同一秒。沒有拍攝時間的檔案，只跟同一次匯入、副檔名不同的檔案合併。不是比第一個點之前的檔名，因為 `scan.0001.tif` 和 `scan.0002.tif` 是兩張。
- **先登記，再上傳**：檔案一登記，所有裝置都看得到照片，標成「還沒備份」。R2 收到完整的原檔並核對雜湊值之後，才寫進 D1 改成「已備份」。
- **由 R2 核對雜湊值**：Worker 沒有足夠的 CPU 時間讀完大檔案，所以存原檔時把 SHA-256 交給 R2，內容不符它會拒絕。R2 只能核對一次送完的檔案，所以分段上傳的先在 `uploads/` 接起來，再複製到 `originals/`，複製時核對。
- **R2 裡的位置**：原檔是 `originals/<雜湊值>`，縮圖和預覽圖是 `thumbnails/<照片編號>/<名稱>` 和 `previews/<照片編號>/<名稱>`。名稱是圖片雜湊值的前 8 個字，換了圖就換網址，所以可以永久快取。
- **每個請求都可以重送**：做到一半中斷，重送會接著做。R2 不接受某個分段時，最多重傳分段，不用換一個新的上傳。沒傳完的分段，六天後在下次上傳大檔案時清掉。
- **變動編號**：寫入照片的同一個 D1 batch 裡，把 `library.last_change` 加一並寫進照片。為什麼不會漏掉，寫在 `worker/src/library/changes.ts`。之後會改到照片的功能都要這樣做，加減照片或改變日期時也要更新 `months`。
- **圖庫編號**：清單帶著隨機的 `library_id`，拿變動時要送回來。還原資料庫之後變動編號會重複，所以要換一個新的（步驟在[部署](deploy.md#還原資料庫)），舊的清單才會重新下載。
- **刪除**：把 `photos.deleted` 設成 1 並給新的變動編號，那一列永遠留著。它的 `files` 在同一個 batch 刪掉。垃圾桶要另外加欄位，因為裡面的照片還救得回來。
- **拍攝時間**：存當地時間，因為相機常常沒寫時區，而圖庫照當地的日期分組。
- **清單**：JSON 由 SQLite 組好，Worker 直接轉送，不逐列處理。

用兩萬兩千張假資料（`shared/testing/fake-library.ts`）在本機量到的數字，上限寫在 `worker/tests/scale.test.ts`：

| 情況 | gzip 後 | 讀取列數 |
|---|---|---|
| 第一批，500 張和每月張數 | 20 KB | 約 1,400 |
| 之後每批 2,500 張 | 95 KB | 約 5,000 |
| 整份清單，10 個請求 | 835 KB | 約 44,000 |
| 沒有變動時更新 | 不到 1 KB | 4 |

整份清單比原本估計的 150 KB 大。照片編號是隨機的 UUID，幾乎壓不小，光是編號就約 450 KB。每台裝置只要下載一次，之後只拿變動。

匯入一張照片，包括 JPG 和 24 MB 的 DNG，寫入約 28 列。免費方案每天可以寫 10 萬列，所以一天大約能匯入 3,500 張。匯入前用檔名查 1,000 個檔案，讀取約 4,000 列。

## 測試和 lint

| 部分 | 怎麼測 |
|---|---|
| 解碼和引擎 | Rust 測試 |
| 畫面、IndexedDB、離線 | Playwright，不另外加 React 元件測試工具，也不用模擬的 IndexedDB |
| 較複雜的 TypeScript 邏輯 | 放在元件外面，用 Node 內建測試 |
| Worker、D1、R2 | Vitest，在本機的 Workers 環境裡跑 |
| passkey | Playwright 的虛擬 passkey，加上真機試一次 |

需要 Worker 的瀏覽器測試放在 `web/tests/ui/cloud`，從 `web/tests/cloud.ts` 拿 `test`，就會連到本機的 Worker、D1 和 R2。每個測試開始時清空 D1，R2 的檔案留到這次執行結束。需要照片時呼叫 `fillCloud()`，它放進和 `pnpm dev:fill` 一樣的假照片、縮圖和預覽圖，沒有原檔，兩萬兩千張約一秒。需要登入的測試先呼叫 `logIn(page)`，它會直接登入並加上虛擬 passkey。Vitest 用 `worker/tests/client.ts` 的 `createLoggedIn()`，每個測試的 D1 和 R2 都是空的。匯入和上傳用 `worker/tests/photos.ts` 的 `createDevice()`。

跟算圖有關的瀏覽器測試，WebGPU 和 WebGL2 都跑，放在 `web/tests`。只跟畫面有關的放在 `web/tests/ui`，手機和電腦兩種大小各跑一次，後端固定用 WebGPU。

Oxlint 和型別檢查會擋下這些錯：

- 呼叫 `try` 開頭的函式卻丟掉結果，就報錯（自訂規則在 `scripts/lint-rules.ts`）。
- 錯誤代碼對應的顯示文字用完整的型別，漏一種就不能編譯。
- 忘了 `await`、`switch` 漏掉情況、React Hook 用錯、檔案互相匯入（Oxlint 內建規則）。

選 Oxlint 是因為 agent 常犯的錯多半要有型別資訊才抓得到，而它直接用 TypeScript 7 的編譯器檢查，這部分在 2026 年 7 月[成為正式功能](https://oxc.rs/blog/2026-07-22-type-aware-linting-stable)。typescript-eslint 還不支援 TypeScript 7（2026-12 查證）。Oxfmt 跟 Oxlint 是同一套工具，排出來的格式和現在幾乎一樣。

Oxlint 的自訂規則還是 alpha，Oxfmt 也還沒出 1.0，所以兩個都鎖定版本，升級時要重新確認。
