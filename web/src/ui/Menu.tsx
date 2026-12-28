import { Menu as MenuIcon } from 'lucide-react';
import { useState } from 'react';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { device, editor, isReady, offline, soak, useEditor, useOffline } from '../app.ts';
import { createDiagnostics } from '../diagnostics.ts';
import type { Backend } from '../engine.ts';
import type { OfflineState } from '../offline/offline.ts';
import type { SoakResult } from '../soak.ts';
import { useStore } from '../store.ts';
import { ICON } from './icon.ts';
import type { FileSource } from './PhotoView.tsx';
import { Popup } from './Popup.tsx';
import styles from './Menu.module.css';

const BACKENDS: { id: Backend; name: string }[] = [
  { id: 'webgpu', name: 'WebGPU' },
  { id: 'webgl2', name: 'WebGL2' },
];

interface Props {
  className: string | undefined;
  /** For another file, where no other button does that. */
  choose?: FileSource | undefined;
}

export function Menu({ className, choose }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Popup
      trigger={
        <>
          <MenuIcon {...ICON} />
          選單
        </>
      }
      className={className}
      title="選單"
      align="end"
      open={open}
      onOpenChange={setOpen}
    >
      {__HAS_LIBRARY__ && !device.isLibrary && (
        <a className={`${styles.row} ${styles.link}`} href="./">
          回到圖庫
        </a>
      )}
      {choose && (
        <button
          type="button"
          className={styles.row}
          disabled={!choose.isPossible}
          onClick={() => {
            choose.act();
            setOpen(false);
          }}
        >
          選擇另一張 RAW
        </button>
      )}
      {device.isLibrary ? (
        <div className={styles.row}>
          步驟
          <span className={styles.note}>只存在這台裝置</span>
        </div>
      ) : (
        <>
          <OfflineRow />
          <InstallRow onDone={() => setOpen(false)} />
        </>
      )}
      <BackendRow />
      <div className={styles.section}>
        <SoakRow />
        <DiagnosticsRow />
        <Facts />
      </div>
      <nav className={`${styles.section} ${styles.links}`}>
        <a href="./licenses.txt">授權</a>
        <a href="https://github.com/yurenju/anthotype">原始碼</a>
      </nav>
    </Popup>
  );
}

const OFFLINE_TEXTS: Record<OfflineState['files'], string> = {
  preparing: '準備中',
  ready: '可以打開和修圖',
  unavailable: '還不能用',
};

function OfflineRow() {
  const files = useOffline((state) => state.files);
  return (
    <div className={styles.row}>
      沒有網路時
      <span className={styles.note} role="status">
        {OFFLINE_TEXTS[files]}
      </span>
    </div>
  );
}

function InstallRow({ onDone }: { onDone: () => void }) {
  const canInstall = useOffline((state) => state.canInstall);
  if (!canInstall) return null;
  return (
    <button
      type="button"
      className={styles.row}
      onClick={() => {
        void offline.install();
        onDone();
      }}
    >
      安裝成 app
    </button>
  );
}

function BackendRow() {
  const active = useEditor((state) => state.gpu?.backend);
  const busy = useEditor((state) => state.busy);
  const running = useStore(soak.store, (state) => state.running);
  const choose = async (backend: Backend) => {
    if (backend === active) return;
    await editor.switchBackend(backend);
    // Keeps the choice when the page is opened again.
    const url = new URL(location.href);
    url.searchParams.set('backend', editor.state.gpu?.backend ?? backend);
    history.replaceState(history.state, '', url);
  };
  return (
    <div className={styles.row}>
      後端
      <span className={styles.backends} role="group" aria-label="後端">
        {BACKENDS.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === active}
            disabled={busy || running}
            onClick={() => choose(id)}
          >
            {name}
          </button>
        ))}
      </span>
    </div>
  );
}

function SoakRow() {
  const { running, result } = useStore(soak.store, (state) => state);
  const ready = useEditor(isReady);
  return (
    <>
      <button
        type="button"
        className={styles.row}
        // A test that waits for a rebuilt engine can still be stopped.
        disabled={!ready && !running}
        onClick={() => (running ? soak.stop() : soak.start())}
      >
        {running ? '停止測試' : '開始 5 分鐘測試'}
        <span className={styles.note}>量速度和穩定度</span>
      </button>
      {result && (
        <p className={styles.status} data-testid="soak-status">
          {describeSoak(result, running)}
        </p>
      )}
    </>
  );
}

function describeSoak(result: SoakResult, running: boolean): string {
  const clock = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const outcomes = {
    finished: '測試完成',
    stopped: '測試已停止',
    running: running ? '測試中' : '上次測試沒有跑完，頁面在途中被關掉',
  };
  return [
    `${outcomes[result.outcome]}：${clock(result.elapsedMs)} / ${clock(result.durationMs)}`,
    `每秒 ${result.perSecond} 次`,
    `最長停頓 ${result.longestGapMs} ms`,
    `顯示卡中斷 ${result.deviceLosses} 次`,
    `錯誤 ${result.errors.length} 個`,
  ].join('，');
}

async function tryCopy(text: string): Promise<Result<null>> {
  try {
    await navigator.clipboard.writeText(text);
    return ok(null);
  } catch (thrown) {
    return failed(new AppError({ code: 'INTERNAL', stage: 'clipboard', message: String(thrown) }));
  }
}

function DiagnosticsRow() {
  const [copied, setCopied] = useState<{ text: string; ok: boolean } | null>(null);
  const copy = async () => {
    const text = JSON.stringify(createDiagnostics(editor.state, soak.store.get().result), null, 2);
    const result = await tryCopy(text);
    setCopied({ text, ok: result.ok });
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

function Facts() {
  const { gpu, photo, timings, updateRate, deviceLosses } = useEditor((state) => state);
  const facts: [string, string | null | undefined][] = [
    ['顯示卡', gpu?.name],
    ['相機', photo && `${photo.make} ${photo.model}`],
    ['尺寸', photo && `${photo.width} × ${photo.height}`],
    ['解碼', timings && `${timings.decodeMs} ms`],
    ['算圖準備', timings && `${timings.prepareMs} ms`],
    ['每秒更新', updateRate && `${updateRate.perSecond} 次`],
    ['最長停頓', updateRate && `${updateRate.longestGapMs} ms`],
    ['顯示卡中斷', deviceLosses > 0 ? `${deviceLosses} 次` : null],
    ['提醒', photo?.warnings.join('；')],
    ['版本', __COMMIT__],
  ];
  return (
    <dl className={styles.facts}>
      {facts.map(
        ([name, value]) =>
          value && (
            <div key={name} style={{ display: 'contents' }}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  );
}
