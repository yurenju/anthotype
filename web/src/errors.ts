import type { ErrorCode } from '../../shared/errors.ts';

/** What the page shows for each error: what happened, and what to do now. */
export const ERROR_TEXTS: Record<ErrorCode, { title: string; text: string }> = {
  RAW_UNSUPPORTED: {
    title: '不支援這個檔案',
    text: '請選 RAW、JPG、HEIC、TIFF、PNG、WebP 或 AVIF。',
  },
  RAW_SENSOR_UNSUPPORTED: {
    title: '還不支援這種感光元件',
    text: '例如 Fujifilm 的 X-Trans。請選其他相機拍的 RAW。',
  },
  RAW_CORRUPT: { title: '讀不出照片', text: '檔案內容損壞。請重新複製一份，或選別的照片。' },
  IMAGE_UNSUPPORTED: {
    title: '還不能修這種圖檔',
    text: '目前可以修 RAW，以及大部分的 JPG、HEIC、TIFF、PNG、WebP 和 AVIF。',
  },
  IMAGE_COLORS_UNSUPPORTED: {
    title: '不能修 CMYK 的照片',
    text: '這是印刷用的色彩。請先用其他軟體轉成 RGB，再打開。',
  },
  IMAGE_CORRUPT: {
    title: '讀不出照片',
    text: '檔案內容損壞。請重新複製一份，或選別的照片。',
  },
  IMAGE_NOT_DECODED: {
    title: '瀏覽器打不開這張照片',
    text: '這個瀏覽器可能不支援 AVIF，或檔案損壞了。請換一個瀏覽器，或重新複製檔案。',
  },
  IMAGE_TOO_LARGE: {
    title: '照片太大',
    text: '照片超過能處理的大小。可以先用其他軟體縮小，再打開。',
  },
  GPU_UNAVAILABLE: {
    title: '不能用這個後端',
    text: '這台裝置或瀏覽器不支援。可以從選單換另一個後端。',
  },
  GPU_DEVICE_LOST: {
    title: '顯示卡中斷',
    text: '重建沒有成功。調整還在，可以再試一次。',
  },
  GPU_OUT_OF_MEMORY: {
    title: '顯示卡記憶體不夠',
    text: '請關掉其他分頁或程式，再試一次。',
  },
  OUT_OF_MEMORY: { title: '記憶體不夠', text: '請關掉其他分頁或程式，再試一次。' },
  EXPORT_FAILED: { title: '寫不出 JPEG', text: '調整還在，可以再試一次。' },
  PARAMS_INVALID: {
    title: '不能用這組色溫和色調',
    text: '這台相機算不出這種光線，畫面停在上一組。',
  },
  GPU_FAILED: { title: '算圖失敗', text: '調整還在，可以再試一次。' },
  NO_IMAGE: { title: '沒有照片', text: '請選一張照片。' },
  NOT_FOUND: { title: '找不到', text: '可能已經換了位置。請重新整理再試一次。' },
  DATABASE_FAILED: {
    title: '雲端資料庫沒有回應',
    text: '可以等一下再試。如果一直發生，可能是今天的免費用量用完了。',
  },
  STORAGE_FAILED: {
    title: '雲端檔案空間沒有回應',
    text: '可以等一下再試。如果一直發生，請到 Cloudflare 後台檢查 R2。',
  },
  REQUEST_INVALID: { title: '伺服器看不懂這個請求', text: '請重新整理頁面，再試一次。' },
  REQUEST_TOO_LARGE: { title: '送出的內容太大', text: '請重新整理頁面，再試一次。' },
  CROSS_SITE: { title: '請求被拒絕', text: '它看起來來自別的網站。請重新整理頁面，再試一次。' },
  TOO_MANY_TRIES: { title: '試太多次了', text: '請等一分鐘再試。' },
  LOGIN_REQUIRED: { title: '登入已經過期', text: '請用 passkey 再登入一次。' },
  LOGIN_TIMED_OUT: { title: '等太久了', text: '請再試一次。' },
  PASSKEY_UNKNOWN: {
    title: '這把 passkey 不能用了',
    text: '它不屬於這個網站，或已經被新的設定取代。請選另一把。',
  },
  PASSKEY_REJECTED: { title: 'passkey 驗證失敗', text: '請再試一次，或用另一把 passkey。' },
  WRONG_ADDRESS: {
    title: '網址不對',
    text: 'passkey 只能在當初設定的網址使用。請改用那個網址，或換一組設定碼重新設定。',
  },
  SETUP_CODE_UNUSABLE: {
    title: '還不能設定',
    text: '設定碼沒有設定，或太容易猜到。請照部署文件產生一組，再試一次。',
  },
  SETUP_CODE_WRONG: { title: '設定碼不對', text: '請檢查有沒有少複製幾個字。' },
  SETUP_CODE_USED: {
    title: '設定碼已經用過',
    text: '請用 passkey 登入。passkey 都不見時，換一組新的設定碼。',
  },
  LINK_INVALID: {
    title: '連結不能用了',
    text: '它過期了，或已經用過。請在登入過的裝置上重新產生。',
  },
  DATABASE_BUSY: { title: '圖庫正在忙', text: '其他裝置也在匯入。請等一下再試。' },
  FILE_UNKNOWN: { title: '雲端還不認得這個檔案', text: '請再試一次，會重新登記這個檔案。' },
  PHOTO_ERASED: {
    title: '這張照片已經永久刪除',
    text: '雲端沒有它的檔案和步驟了，所以不能再打開或修改。',
  },
  UPLOAD_GONE: { title: '上傳中斷太久', text: '請再試一次，會從頭上傳這個檔案。' },
  UPLOAD_INCOMPLETE: { title: '檔案還沒傳完', text: '請再試一次，會接著傳剩下的部分。' },
  UPLOAD_CORRUPT: {
    title: '上傳的內容不完整',
    text: '雲端收到的檔案和裝置上的不同，所以沒有保存。請再試一次，或從原本的地方再匯入一次。',
  },
  EDITS_CONFLICT: {
    title: '另一台裝置也改過這張照片',
    text: '兩邊的步驟都會留著，等一下會自動同步。',
  },
  EDITS_INCOMPLETE: { title: '有些步驟沒有送到', text: '等一下會自動再送一次。' },
  LIST_OUTDATED: { title: '圖庫清單過期了', text: '請重新整理，會再下載一次清單。' },
  CLOUD_UNAVAILABLE: {
    title: '雲端暫時不能用',
    text: '可能是今天的免費用量用完了，或 Cloudflare 出了狀況。請等一下再試。',
  },
  FILE_UNREADABLE: {
    title: '讀不到檔案',
    text: '請確認記憶卡還插著、檔案沒有被移走，再試一次。',
  },
  DEVICE_FULL: { title: '這台裝置的空間不夠', text: '請先清出空間，再試一次。' },
  DEVICE_STORAGE_FAILED: {
    title: '不能把檔案存到這台裝置',
    text: '私密瀏覽的視窗可能不允許。請用一般的視窗，再試一次。',
  },
  DEVICE_FILE_MISSING: {
    title: '裝置上的檔案不見了',
    text: '瀏覽器的資料可能被清掉了。請從原本的地方再匯入一次。',
  },
  CATALOG_MISSING: {
    title: '這個資料夾裡沒有 Lightroom 的目錄檔',
    text: '目錄檔的副檔名是 .lrcat，通常在「圖片」裡的 Lightroom 資料夾。',
  },
  CATALOG_OPEN: {
    title: 'Lightroom Classic 還開著',
    text: '關掉它，再選一次。開著的時候，最近的改變可能還沒寫進目錄檔。',
  },
  CATALOG_UNSUPPORTED: {
    title: '還不能匯入這個圖庫',
    text: '目前只支援和雲端版 Lightroom 同步的圖庫，這個目錄檔裡沒有同步的照片。',
  },
  CATALOG_UNREADABLE: {
    title: '讀不出這個目錄檔',
    text: '檔案可能損壞或正在被使用。用 Lightroom Classic 打開它一次，關掉後再選一次。',
  },
  EDITED_ELSEWHERE: {
    title: '這張照片正在另一個分頁修',
    text: '在這裡修的話，另一個分頁會停下來。調整會從最後存好的那一步接著。',
  },
  EDITS_TOO_NEW: {
    title: '這張照片用新版修過',
    text: '這個分頁還是舊版，看不懂新的調整。請關掉其他修圖的分頁，再重新整理來更新。照片和調整都還在。',
  },
  ORIGINAL_CORRUPT: {
    title: '下載的原檔不完整',
    text: '內容和備份時的不同，所以沒有留下來。請再試一次。',
  },
  ORIGINAL_ELSEWHERE: {
    title: '原檔還沒備份',
    text: '它還在另一台裝置等待上傳，備份好才能在這裡修。',
  },
  IMPORT_INTERRUPTED: {
    title: '匯入到一半頁面就關掉了',
    text: '請從原本的地方再匯入一次。',
  },
  PROGRAM_NOT_LOADED: {
    title: '程式沒有載入',
    text: '請檢查網路，再試一次。還是不行的話，請重新整理頁面。',
  },
  DECODER_NOT_LOADED: {
    title: '還不能打開 HEIC',
    text: '第一次打開 HEIC 時，要連上網路下載需要的程式，之後離線也能用。請檢查網路，再試一次。還是不行的話，請重新整理頁面。',
  },
  IMAGE_TOO_SLOW: { title: '畫這張照片花太久了', text: '原檔照樣會備份。' },
  IMAGE_UNREADABLE: { title: '畫不出這張照片', text: '原檔照樣會備份。' },
  OFFLINE: { title: '連不到伺服器', text: '請檢查網路，再試一次。' },
  PASSKEY_CANCELLED: {
    title: '沒有完成 passkey 驗證',
    text: '可能是取消了，或等太久。請再試一次。',
  },
  PASSKEY_EXISTS: { title: '這台裝置已經有 passkey', text: '可以直接登入，不用再加入。' },
  PASSKEY_UNSUPPORTED: {
    title: '這個瀏覽器不能用 passkey',
    text: '請更新瀏覽器或換一個，並確認網址是 https 開頭、裝置有設定螢幕鎖。',
  },
  INTERNAL: {
    title: '發生沒有預期的錯誤',
    text: '可以再試一次。還是不行的話，請重新整理頁面。',
  },
};

/** In one line, where there is no room for a title. */
export const describeError = (code: ErrorCode): string =>
  `${ERROR_TEXTS[code].title}。${ERROR_TEXTS[code].text}`;
