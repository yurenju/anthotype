# 查線上的問題

登入的裝置和伺服器會把做過的事寫成**診斷紀錄**，存在架站的人自己的 Cloudflare（Workers Logs）。記什麼、記誰的、怎麼送，見 `docs/tech-stack.md` 的「診斷紀錄」。

## 什麼時候查

使用者說網站上發生了問題，例如「剛剛在手機按重設，一直停在同步中」，先查紀錄，再猜原因。需要知道的只有三件事：做了什麼、大概什麼時候、手機還是電腦。

Cloudflare 免費方案只留 7 天，所以先查，再做別的。

## 怎麼查

```bash
pnpm diagnostics --from 2h --device phone --zone Asia/Taipei
pnpm diagnostics --from 2026-12-28T15:00+08:00 --to 2026-12-28T15:30+08:00
```

- `--from`、`--to`：`90m`、`2h`、`3d` 是多久以前，也可以寫帶時區的時間。預設是最近一小時。
- `--device`：`phone`、`computer`，或紀錄裡的裝置代號（8 個字）。不知道是哪台裝置的請求也會列出來，寫成 `?`，例如瀏覽器自己載入縮圖失敗。
- `--zone`：印出來的時間用哪個時區。雲端環境的時區是 UTC，使用者的不是。
- `--json`：每行一個 JSON，適合再用程式整理。
- `--all`：加上 Cloudflare 自己記下的全部請求，包括沒登入的人，被攻擊時有用。加上 `--json` 才有 IP 和瀏覽器等全部欄位。**這些內容可能有 IP 和網址，不要貼進 issue、PR 或任何公開的地方。**

這個指令只讀不寫。

## 怎麼讀

照時間排好，同一次操作（`operation`）的放在一起，裝置和伺服器的紀錄也是。每行依序是時間、哪台裝置、發生什麼事，再來是欄位。

| 看到 | 意思 |
|---|---|
| `start` | 開始做一件事，`work` 是哪一件 |
| `end` | 結束。`result` 是 `done`、`failed` 或 `cancelled`，失敗時有 `code` 和停在哪一步（`step`）。`slowest` 是最久的一步 |
| `stuck` | 超過 30 秒沒有進展，`step` 是停在哪裡。上傳大檔案時會等久一點，因為瀏覽器不說傳了多少 |
| `moved` | 卡住之後又動了，`ms` 是停了多久 |
| `waits` | 有步驟還沒同步，而且超過 30 秒沒有任何一張送出去。`leads` 是這個分頁負不負責送，`runs` 是現在有沒有在送 |
| `bug` | 頁面沒接住的錯誤，有名稱和程式碼位置，沒有訊息 |
| `server for …` | 伺服器收到的請求：路由、狀態碼、錯誤代碼和耗時 |
| `server  schedule` | 伺服器自己排程做的事，沒有裝置，所以用 `--device` 時也會列出來 |

`work` 和 `step` 的清單和說明在 `shared/diagnostics.ts`。

- **有 `start`、沒有 `end`**：還在做、卡住，或頁面被關掉。後面有 `stuck` 就是卡住。
- **`sync` 一直 `failed`、`code` 是 `OFFLINE`**：沒有網路，或伺服器沒有回應。送步驟時約 15 秒沒有回應就放棄再試，所以會是一連串失敗，不是 `stuck`。旁邊通常有一筆 `waits`，之後有 `result=done` 就是好了。
- **`work=choose`**：選完照片到全部看完，看的時候清單已經出現。`step=files` 是讀檔案，`cancelled` 是還沒看完就按了匯入或取消。選檔畫面本身的時間不在裡面。
- **`work=preview`**：打開照片時的大張預覽圖，超過 2 秒或失敗才有，沒有 `start`，中途離開的也算。只有 `stuck` 就是一直沒載好。失敗會馬上再試一次，所以常有兩筆。`downloadMs` 長是網路慢，`decodeMs` 長是瀏覽器解碼慢，但視窗被蓋住或電腦睡眠時也可能變長。
- **`work=photo-update`**：把標記送到雲端。和 `preview` 一樣沒有 `start`，超過 5 秒或失敗才有紀錄，所以沒有紀錄不代表沒有送。`work=album-update` 是相簿的，規則一樣。
- **`work=erase`**：有人按了永久刪除，`photos` 是開始刪的張數，從這時起救不回來。
- **`work=erase-files`**：接著從雲端刪檔案，可能送很多個請求，`photos` 是這一輪刪完的張數。失敗會自己再試，沒做完的下次打開圖庫接著做。打開圖庫時接著做的，超過 5 秒或失敗才有紀錄。
- **`schedule` 的 `work=expire`**：每天台灣時間 2 點到 3 點，永久刪除在垃圾桶滿 30 天的照片，每兩分鐘一次。`marked` 是這次找到幾張，`photos` 是刪完幾張，包括之前沒刪完的，`left` 是還剩幾張。失敗時有 `code`，`step=mark` 是停在找照片，`step=erase` 是停在刪檔案。沒有照片要刪就不寫，要看排程有沒有執行，用 `--all`，或到 Cloudflare 的「Workers & Pages」→ `anthotype` →「Settings」→「Triggers」看。同樣的失敗每天出現，`left` 又一直不是 0，就是有照片刪不掉。
- **`attempt` 跳著出現**：連續失敗第四次以後，只記第 8、16、32…次，免得擠掉更早的紀錄。成功的一定會記。
- **有 `waits`、沒有 `sync`**：沒有分頁在送。看 `leads` 和 `runs`。
- **裝置有操作、伺服器沒有同樣 `operation` 的請求**：請求沒有送到。成功的縮圖和預覽圖伺服器本來就不記，`open` 查步驟的請求也沒有編號。
- **`photo`** 是原檔雜湊值的前 8 碼，可以拿來找同一張照片的其他紀錄。
- **`bug` 的位置**是建置後的檔案，例如 `library-B2x.js:1:2345`。切到 `commit` 那一版跑 `pnpm build`，檔名相同時才對得上。
- **裝置的時鐘**可能不準，印出來的時間已經換算成伺服器的時鐘。`--json` 裡的 `at` 是原本的。

查不到時，可能是：

- 裝置還沒送。平常約 10 秒後送，離線或登入過期時要等恢復。
- 那個人沒有登入，或已經登出。
- 那一天的額度用完了，見 `docs/deploy.md` 的「網站會記下什麼」。
- 出問題的就是送紀錄的這一段。

這時請使用者在選單按「複製診斷資訊」，把內容貼過來。裡面有那台裝置最近的紀錄和同步的狀態。修圖頁複製的還有調整參數，可以用 `pnpm debug:browser --diagnostics` 重現。

紀錄裡沒有檔名、地點、照片內容和調整的數值，所以可以寫進 issue，但只貼需要的幾行。

## 第一次設定

需要一把只能讀紀錄的 Cloudflare token，和部署用的分開。建立和填寫都由使用者自己做。**不要請使用者把 token 貼進對話**，也不要替他填。

### 1. 建立 token

1. 打開 Cloudflare 右上角的個人選單 →「Settings」→「User settings」→「API credentials」→「API tokens」→「Create token」，選「Start from scratch」。
2. 名稱填 `anthotype logs`，權限只加一項：「Account」的「Workers Observability」，選「Read」。
3. 帳號的範圍只選放 anthotype 的那一個，不要留在「All accounts」。
4. 建立後複製 token，它只會顯示一次。

這把 token 讀得到這個帳號裡所有 Worker 的紀錄，包括 Cloudflare 記下的請求，但不能改任何東西。

### 2. 設定到 claude.ai/code 的環境

在雲端環境的設定做這兩件事：

- **網路**：允許連到 `api.cloudflare.com`。
- **Network secrets**：主機填 `api.cloudflare.com`，header 是 `Authorization`，內容是 `Bearer ` 加上 token。session 裡看不到它，由代理伺服器在送出時換上去。

再加上兩個環境變數，它們不是密鑰：

| 名稱 | 內容 | 必填 |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | 帳號的 Account ID | 建議填，因為這把 token 不一定列得出帳號 |
| `ANTHOTYPE_NAME` | Worker 的名稱 | 部署時改過名稱才需要，只有 `--all` 會用到 |

Network secret 存好約一分鐘後，現有的 session 就能用。環境變數要開新的 session 才看得到。

### 在自己的電腦

把 token 放在環境變數 `CLOUDFLARE_LOGS_TOKEN`，另外兩個變數一樣。
