import type { ErrorCode } from '../../shared/errors.ts';

/** What the page shows for each error: what happened, and what to do now. */
export const ERROR_TEXTS: Record<ErrorCode, { title: string; text: string }> = {
  RAW_UNSUPPORTED: { title: '不支援這個檔案', text: '請選相機或手機拍的 RAW。' },
  RAW_SENSOR_UNSUPPORTED: {
    title: '還不支援這種感光元件',
    text: '例如 Fujifilm 的 X-Trans。請選其他相機拍的 RAW。',
  },
  RAW_CORRUPT: { title: '讀不出照片', text: '檔案內容損壞。請重新複製一份，或選別的 RAW。' },
  IMAGE_TOO_LARGE: { title: '照片太大', text: '照片超過這台裝置能處理的大小。' },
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
  PARAMS_INVALID: {
    title: '不能用這組色溫和色調',
    text: '這台相機算不出這種光線，畫面停在上一組。',
  },
  GPU_FAILED: { title: '算圖失敗', text: '調整還在，可以再試一次。' },
  NO_IMAGE: { title: '沒有照片', text: '請選一張 RAW。' },
  NOT_FOUND: { title: '找不到', text: '可能已經換了位置。請重新整理再試一次。' },
  DATABASE_FAILED: {
    title: '雲端資料庫沒有回應',
    text: '可以等一下再試。如果一直發生，可能是今天的免費用量用完了。',
  },
  STORAGE_FAILED: {
    title: '雲端檔案空間沒有回應',
    text: '可以等一下再試。如果一直發生，請到 Cloudflare 後台檢查 R2。',
  },
  INTERNAL: {
    title: '發生沒有預期的錯誤',
    text: '可以再試一次。如果一直發生，請從選單複製診斷資訊回報。',
  },
};
