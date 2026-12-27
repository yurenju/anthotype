/** See `ErrorCode` in crates/frame/src/error.rs. */
export type ErrorCode =
  | 'PARAMS_INVALID'
  | 'RAW_UNSUPPORTED'
  | 'RAW_SENSOR_UNSUPPORTED'
  | 'RAW_CORRUPT'
  | 'GPU_UNAVAILABLE'
  | 'GPU_DEVICE_LOST'
  | 'GPU_OUT_OF_MEMORY'
  | 'GPU_FAILED'
  | 'IMAGE_TOO_LARGE'
  | 'NO_IMAGE'
  /** A bug in the page itself. Rust never reports it. */
  | 'INTERNAL';

export interface ErrorInfo {
  code: ErrorCode;
  stage: string;
  message: string;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly stage: string;

  constructor({ code, stage, message }: ErrorInfo) {
    super(message);
    this.code = code;
    this.stage = stage;
  }

  toJSON(): ErrorInfo {
    return { code: this.code, stage: this.stage, message: this.message };
  }
}

/** Turns anything thrown into an AppError. Rust throws errors as JSON strings. */
export function toAppError(thrown: unknown, stage: string): AppError {
  if (thrown instanceof AppError) return thrown;
  if (typeof thrown === 'string' && thrown.startsWith('{')) {
    return new AppError(JSON.parse(thrown));
  }
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return new AppError({ code: 'INTERNAL', stage, message });
}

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
  INTERNAL: {
    title: '發生沒有預期的錯誤',
    text: '可以再試一次。如果一直發生，請從選單複製診斷資訊回報。',
  },
};
