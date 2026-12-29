# 部署

把 anthotype 放到自己的 Cloudflare 帳號。設定一次之後，每次推到 `main`，GitHub Actions 會在檢查通過後自動部署。

照片會存在自己的帳號裡。Worker、D1 資料庫和 R2 儲存空間（bucket）都由部署程式建立，不用手動建。

有兩種做法，結果一樣：

- **用 script**（建議）：它會打開該去的網頁、檢查每一步，再把設定寫進 GitHub 和 Cloudflare。
- **自己動手**：從[第 1 步](#1-準備-cloudflare-帳號)開始照著做。

Cloudflare 後台的文字偶爾會改，找不到按鈕時，找意思相近的。

## 需要什麼

- 一個 Cloudflare 帳號，免費方案就可以。
- 一張信用卡或其他付款方式。R2 要先有付款方式才能啟用，沒有超過免費額度就不收錢。
- 一個 GitHub 帳號，裡面有這個 repo 或它的 fork。
- 自己的網域，可有可無。

R2 每個月免費 10 GB，超過的部分每 GB 每月 0.0185 美元。2027-01-01 以前訂閱的，到 2027-03-15 為止是 0.015 美元（2026-12 查的）。照片很容易超過 10 GB，而且 Cloudflare 不會在超過時自動停止，最新的價格看 [R2 的價格](https://developers.cloudflare.com/r2/pricing/)。

## 用 script 設定

在 WSL、Linux 或 macOS 的終端機執行。需要 git、curl 和 [GitHub CLI](https://cli.github.com/)（`gh`），不需要 Node 和 pnpm。用自己的 fork 時，clone 的也要是 fork。

```bash
cd anthotype
bash scripts/setup-cloudflare.sh
```

它會帶你做完下面的第 1 到第 7 步，分成五關：

1. 選資料的位置、名稱和網址。
2. 建立 API token。網頁上的權限會先填好，貼上之後會檢查權限和 R2，用自己的網域時也會檢查有沒有同名的 DNS 紀錄。
3. 部署，並等它完成。
4. 確認網站、資料庫和儲存空間都正常。
5. 產生設定碼、寫進 Worker、放進剪貼簿，再帶你建立第一把 passkey。

- **中途可以離開。** 再執行一次，會略過已經完成的關卡。
- **重做某一關**：在後面加上編號，例如 `bash scripts/setup-cloudflare.sh 5`。
- **密鑰不會顯示，也不會存成檔案。** token 只存進 GitHub 的 Secrets，設定碼只存進 Worker。GitHub 的 Secrets 讀不回來，所以隔一段時間再執行第 4、5 關時，可能要再貼一次 token。
- 部署之前只能確認 token 可以「讀取」。少了「Edit」的話，會在第 3 關部署時失敗，回到第 2 關修正。

## 1. 準備 Cloudflare 帳號

1. 到 <https://dash.cloudflare.com/sign-up> 註冊，並完成 email 驗證。
2. 從左邊選單打開「Storage & databases」→「R2」→「Overview」，照畫面加上付款方式，完成 R2 的訂閱。不用建立 bucket。
3. 從左邊選單打開「Workers & Pages」。第一次打開時，帳號會得到一個 `<名稱>.workers.dev` 的網域。如果畫面請你選名稱，就選一個。
4. 在同一頁的「Account Details」複製「Account ID」，第 4 步會用到。

## 2. 決定網址

passkey 只能在建立時的網址使用。之後換網址就要重新註冊，所以先決定好。

- **用 workers.dev**：不用做任何事，網址是 `https://anthotype.<名稱>.workers.dev`。
- **用自己的網域**：
  1. 網域要先加進同一個 Cloudflare 帳號，狀態是「Active」。
  2. 選一個沒有用過的子網域，例如 `photos.example.com`。到網域的「DNS」→「Records」，確認沒有同名的紀錄。**同名的紀錄會直接被部署程式蓋掉，不會先問**，原本的網站就打不開。
  3. 不用自己加 DNS 紀錄，部署時會建立紀錄和憑證。

用了自己的網域之後，workers.dev 的網址會關閉，讓網站只有一個網址。

## 3. 建立 API token

GitHub Actions 用它代表你部署。

1. 打開右上角的個人選單 →「Settings」→「User settings」→「API credentials」→「API tokens」→「Create token」。
2. 在「Policies」選「Start from scratch」。不要用現成的「Edit Cloudflare Workers」範本，它沒有 D1 的權限。
3. 名稱填 `anthotype deploy`，再加上這些權限：

   | 範圍 | 項目 | 權限 | 用途 |
   |---|---|---|---|
   | Account | Workers Scripts | Edit | 部署 Worker、網頁和每天的排程 |
   | Account | D1 | Edit | 建立資料庫和套用變更 |
   | Account | Workers R2 Storage | Edit | 建立 bucket |
   | Zone | Workers Routes | Edit | 只有用自己的網域時才需要 |

   有些畫面把「Edit」寫成「Write」，意思相同。用 script 又有自己的網域時，還要「Zone」和「DNS」的 Read，用來檢查同名的 DNS 紀錄。
4. 帳號的範圍只選這個帳號，不要留在「All accounts」。用自己的網域時，網域的範圍也只選那一個，不要留在「All zones」。到期日維持「No expiration」，IP 不用限制。
5. 按「Continue to summary」，在「Permission policies」確認沒有「All accounts」和「All zones」，有的話按「Back」回去改。
6. 按「Create token」，然後複製 token。它只會顯示一次。

這個 token 可以刪掉照片，所以不要貼到其他地方。如果外流，到同一頁把它刪掉，再建一個新的。

## 4. 設定 GitHub

打開 repo 的「Settings」→「Secrets and variables」→「Actions」。

在「Secrets」分頁，用「New repository secret」加上：

| 名稱 | 內容 | 必填 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | 第 3 步的 token | 是 |
| `CLOUDFLARE_ACCOUNT_ID` | 第 1 步的 Account ID | 是 |
| `ANTHOTYPE_DOMAIN` | 自己的網域，例如 `photos.example.com`，前面不加 `https://` | 用自己的網域時 |

網域放在 Secrets，是因為公開 repo 的執行記錄誰都看得到。部署程式也會把記錄裡的網址遮掉。

在「Variables」分頁，用「New repository variable」加上：

| 名稱 | 內容 | 必填 |
|---|---|---|
| `ANTHOTYPE_LOCATION` | 資料放在哪一區，見下面 | 建議填 |
| `ANTHOTYPE_NAME` | Worker、資料庫和 bucket 的名稱，預設是 `anthotype`。只能用小寫英文、數字和 `-` | 否 |

`ANTHOTYPE_LOCATION` 選離自己最近的：`apac`（亞太）、`oc`（大洋洲）、`weur`（西歐）、`eeur`（東歐）、`wnam`（北美西部）、`enam`（北美東部）。

**這兩個變數要在第一次部署之前決定。**

- 位置只在建立時有用，之後改了也不會搬。不填的話，Cloudflare 會選離 GitHub 的機器近的地方，通常不在亞洲。
- 名稱改了會建立一組新的、空的資料庫和 bucket。原本的還在，但網站不會用它。

如果是 fork，還要到「Actions」分頁啟用 workflow。

## 5. 部署

1. 打開 repo 的「Actions」→「Verify」→「Run workflow」，分支選 `main`。之後推到 `main` 會自動執行。
2. 等全部的 job 都完成，最後一個是 `deploy`。前面的要跑完所有測試，第一次還要編譯，可能要十幾分鐘。

沒有設定兩個必填的密鑰時，`deploy` 會略過並顯示原因，整個流程仍然是綠的。

## 6. 設定碼和第一把 passkey

設定碼證明網站是你的，建立第一把 passkey 時要輸入。還沒設定時，誰都不能註冊。

1. 產生一組隨機的設定碼，不要自己想。用密碼管理員產生 32 個以上的英文和數字，或執行：

   ```bash
   openssl rand -hex 32
   ```

2. 到 Cloudflare 的「Workers & Pages」→ `anthotype` →「Settings」→「Variables and Secrets」→「Add」。
3. 類型選「Secret」，名稱填 `SETUP_CODE`，內容貼上設定碼，再按「Deploy」。之後重新部署不會動到它。
4. 打開網址，輸入設定碼並建立 passkey。

設定碼少於 24 個字、重複的字太多，或看起來像範例時，網站會當作沒有設定。用過一次就不能再用，所以不用保存，也不用刪掉。

要在其他裝置登入時，從圖庫的選單按「新增裝置」，把連結傳到那台裝置打開。passkey 有在裝置之間同步的話，直接登入就好。

## 7. 確認成功

1. 到 Cloudflare 的「Workers & Pages」打開 `anthotype`，可以看到它的網址。
2. 打開網址，會看到圖庫。照片從圖庫打開來修。
3. 打開 `<網址>/api/status`，應該看到：

   ```json
   {"database":"ok","storage":"ok","checkedAt":1798354594412}
   ```

這個 API 會真的寫入並讀回資料庫和 bucket，最多一分鐘檢查一次，所以修好問題之後要等一分鐘再看。

## 出錯時

先看 GitHub Actions 裡 `deploy` 的記錄。

| 看到 | 怎麼處理 |
|---|---|
| `Not deployed: …` | 兩個必填的密鑰少了一個，或名稱打錯 |
| `Please enable R2` | 還沒完成第 1 步的 R2 訂閱 |
| `Authentication error` | token 的權限或帳號不對，重做第 3 步 |
| `register a workers.dev subdomain` | 打開一次「Workers & Pages」，再部署一次 |
| `Cron schedules:` 後面有錯誤，部署失敗 | 新的 Worker 已經換上，只有排程沒設好，見[每天的排程](#每天的排程) |
| 網頁打不開，但部署成功 | 新網域的憑證要等幾分鐘 |
| 網站顯示「還不能設定」 | 沒有 `SETUP_CODE`，名稱打錯，或太容易猜到。重做第 6 步 |
| 網站顯示「設定碼不對」 | 換成重新產生的設定碼，貼上時不要漏字 |
| 狀態顯示 `DATABASE_FAILED` | 可能是今天的 D1 免費用量用完了，每天 UTC 0 點重新計算 |
| 狀態顯示 `STORAGE_FAILED` | 到「R2」確認 bucket 還在，訂閱也正常 |

`/api/status` 的詳細錯誤在 Cloudflare 的「Workers & Pages」→ `anthotype` →「Observability」。

修好後重新執行「Verify」。部署可以重複執行，不會動到已經有的資料。

## 照片放在哪裡

- 原檔在 bucket 的 `originals/`，名稱是內容的雜湊值。原本的檔名記在資料庫，也寫在每個檔案的 metadata。
- 沒傳完的檔案會自動清掉，不用另外設定。R2 預設的規則會在七天後清掉沒傳完的分段，請留著。
- 不要自己加上會刪除檔案的規則（lifecycle rule），也不要手動改 bucket 裡的檔案，否則原檔會遺失。

## 每天的排程

刪除的照片在垃圾桶留 30 天，之後由 Worker 自己永久刪除。它每天 UTC 18 點（台灣時間凌晨 2 點）開始，一小時內每兩分鐘做一次，每次最多 20 張，所以一天最多 600 張。一次刪很多時會分好幾天刪完，還沒輪到的照片仍然可以救回。

- **不用自己設定**：部署時會一起設好。到 Cloudflare 的「Workers & Pages」→ `anthotype` →「Settings」→「Triggers」，應該看到 `*/2 18 * * *`。剛部署完可能要等最多 15 分鐘才生效。
- **token 的權限**：部署時用 `Workers Scripts` 的 Edit 設定排程，已經在真的帳號上確認夠用。
- **排程的數量**：免費方案一個帳號最多五個，由所有 Worker 一起用，anthotype 用一個。滿了就設不上，要先刪掉別的，再部署一次。設好之前照片會一直留在垃圾桶，其他功能照常可以用。
- **第一次有這個功能時**：已經在垃圾桶的照片至少再留七天，從新的 Worker 第一次列出垃圾桶，或第一次執行排程時算起。部署到一半失敗，也不會先開始算。

看它做了什麼，見 [`docs/agents/diagnostics.md`](agents/diagnostics.md)。

## 匯入的上限

一天大約能匯入 3,300 張照片（同時有 JPG 和 DNG），這是免費方案的 D1 寫入上限。超過之後網站會顯示資料庫沒有回應，UTC 0 點之後可以繼續。

## 網站會記下什麼

為了出問題時找得到原因，網站會寫紀錄。全部只在自己的 Cloudflare 帳號裡，在「Workers & Pages」→ `anthotype` →「Observability」看得到，沒有送給其他人。

- **診斷紀錄**：登入的裝置和伺服器做了什麼，例如匯入幾張、同步花多久、錯誤代碼。沒有檔名、地點、照片內容和調整的數值，也不記沒登入的人。
- **Cloudflare 自己記的請求**：每個送到 Worker 的請求，包括沒登入的人，可能有網址、IP 和瀏覽器的種類。網站被攻擊時可以用來查。

兩種共用同一份額度。照 [Workers Logs 的價格](https://developers.cloudflare.com/observability/pricing/)（2026-12 查的），免費方案每天 0.5 GB，留 7 天，由帳號裡所有的 Worker 一起用。用完之後，到 UTC 0 點以前的紀錄都不會留下來，網站照常可以用。被大量攻擊時額度可能很快用完，之後的診斷紀錄就會漏掉。

登出時，裝置上還沒送出的紀錄會刪掉。不想留紀錄時，把 `worker/wrangler.jsonc` 的 `observability` 關掉再部署。

要讓 agent 幫忙查問題，見 [`docs/agents/diagnostics.md`](agents/diagnostics.md)。

## 還原資料庫

D1 的 Time Travel 可以把資料庫還原到過去某個時間，免費方案最多七天前。先關掉所有裝置上的網站，再照[從自己的電腦部署](#從自己的電腦部署)準備好環境和密鑰，在 repo 的根目錄執行：

```bash
worker/node_modules/.bin/wrangler d1 time-travel restore anthotype --timestamp=2026-12-24T10:00:00Z
worker/node_modules/.bin/wrangler d1 execute anthotype --remote --command "UPDATE library SET library_id = lower(hex(randomblob(16))), last_change = last_change + 1000000, trash_kept_until = NULL; UPDATE edits SET pictured = NULL, edited_thumbnail = NULL, edited_preview = NULL, edited_ratio = NULL, edited_color = NULL"
```

第二行一定要做。它給圖庫新的編號，讓每台裝置重新下載清單。少了它，裝置可能漏掉新的照片，或留著已經不存在的照片。它也讓修過的照片先顯示沒修過的樣子，因為當時的預覽圖可能已經換掉了。在有原檔的裝置再打開來修時，會重新做。

它也讓垃圾桶裡的照片至少再留七天，從之後第一次打開圖庫或執行排程時算起。還原的資料可能把已經救回的照片放回垃圾桶，而且時間早就到了，所以不要在台灣時間凌晨 2 點到 3 點之間還原，兩行要接著做。做完之後打開垃圾桶，把要留的救回。

兩行做完後，一律重新部署一次。資料表的格式也會還原到那個時間，和現在的程式可能不合，例如步驟會不能同步。部署會補上缺少的變更，已經是最新的就什麼都不改。

如果第二行說沒有 `trash_kept_until` 這類欄位，是因為還原到還沒有這個功能的時候。先重新部署補上欄位，再做第二行，之後不用再部署。

R2 的檔案不會跟著還原。在那個時間之後匯入的照片，要重新匯入才會出現。

那個時間之後永久刪除的照片，會和原檔不見的樣子一起回來，因為 R2 裡已經沒有它們的檔案。原檔還在別的地方時，先把這些照片永久刪除，再重新匯入。

哪些檔案已經永久刪除，也記在資料庫，會跟著還原。裝置只清掉雲端說已經永久刪除的原檔，所以因為還原而從圖庫消失的照片，修過它的裝置還留著原檔和步驟。

那個時間之後的修圖步驟，還在裝置上的不會不見。在那台裝置再打開那張照片時，會重新送到雲端。

## passkey 全部遺失時

照第 6 步產生一組**新的**設定碼，用「Edit」換掉原本的 `SETUP_CODE`，再打開網址重新設定。

完成後，所有舊的 passkey、登入和新增裝置的連結都會失效，照片不受影響。裝置遺失或被偷時，也可以用這個方法把它登出，讓它拿不到新的資料和原檔。但那台裝置已經下載的清單和縮圖還在它的瀏覽器裡，要在那台裝置上按「登出」才會清掉。換網址時也要重新設定。

## 從自己的電腦部署

不想用 GitHub Actions 時，先照 `CLAUDE.md` 的「開發環境」準備好，再執行：

```bash
export CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…
export ANTHOTYPE_LOCATION=apac   # 其他設定也用同樣的名稱
pnpm build && pnpm deploy:cloudflare
```
