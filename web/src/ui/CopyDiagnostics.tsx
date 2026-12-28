import { useState } from 'react';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import styles from './Menu.module.css';

/** Asks at once, because some browsers only allow it right after someone has pressed. */
async function tryCopy(text: Promise<string>): Promise<Result<null>> {
  try {
    const blob = text.then((text) => new Blob([text], { type: 'text/plain' }));
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    return ok(null);
  } catch (thrown) {
    return failed(new AppError({ code: 'INTERNAL', stage: 'clipboard', message: String(thrown) }));
  }
}

/** For the menu of either page. */
export function CopyDiagnostics({ create }: { create: () => Promise<object> }) {
  const [copied, setCopied] = useState<{ text: string; ok: boolean } | null>(null);
  const copy = async () => {
    const text = create().then((value) => JSON.stringify(value, null, 2));
    const result = await tryCopy(text);
    setCopied({ text: await text, ok: result.ok });
  };
  return (
    <>
      <button type="button" className={styles.row} onClick={copy}>
        複製診斷資訊
        <span className={styles.note} role="status">
          {copied && (copied.ok ? '已複製' : '請手動複製')}
        </span>
      </button>
      {copied && (
        <textarea
          className={styles.diagnostics}
          readOnly
          aria-label="診斷資訊"
          value={copied.text}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </>
  );
}
