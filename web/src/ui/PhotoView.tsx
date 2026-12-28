import { CircleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ErrorCode } from '../../../shared/errors.ts';
import {
  device,
  editor,
  exporter,
  offline,
  useCanEdit,
  useDevice,
  useEditor,
  useToast,
} from '../app.ts';
import { isCropping } from '../crop-editing.ts';
import { ERROR_TEXTS } from '../errors.ts';
import { isMasking } from '../mask-editing.ts';
import { pullTarget, usePulling } from '../pulling.ts';
import { useStore } from '../store.ts';
import { offersFullSize, ratioText, useZoom, zoomToFullSize } from '../zoom.ts';
import { CropFrame } from './CropFrame.tsx';
import { UnsavedNote } from './DeviceNotes.tsx';
import { ICON } from './icon.ts';
import { MaskHandles } from './MaskHandles.tsx';
import { usePhotoGestures } from './use-photo-gestures.ts';
import styles from './PhotoView.module.css';

interface Props {
  /** Around the photo, and around the frame of a crop. */
  padding: number;
  cropPadding: number;
  onChoose: () => void;
}

export function PhotoView({ padding, cropPadding, onChoose }: Props) {
  const stage = useRef<HTMLElement>(null);
  const photo = useRef<HTMLDivElement>(null);
  const cropping = useEditor(isCropping);
  const masking = useEditor(isMasking);
  usePhotoGestures(stage, photo, padding, !cropping);
  useEffect(() => {
    if (photo.current) editor.attach(photo.current);
  }, []);
  const toast = useToast();
  const hasNote = useDevice((state) => (state.open?.unsaved ?? null) !== null);
  const pulling = usePulling((state) => pullTarget(state) !== null);
  return (
    <main ref={stage} id="view" className={`${styles.stage} ${pulling ? styles.pulling : ''}`}>
      <div ref={photo} className={styles.photo} />
      {cropping && <CropFrame stageRef={stage} photoRef={photo} padding={cropPadding} />}
      {masking && <MaskHandles />}
      {!cropping && <Zoom />}
      <Message onChoose={onChoose} />
      <UnsavedNote />
      <div role="status">
        {toast && (
          <span className={`${styles.toast} ${hasNote ? styles.belowNote : ''}`}>{toast}</span>
        )}
      </div>
    </main>
  );
}

/** How large the photo is shown, or the way to see its details. */
function Zoom() {
  const canEdit = useCanEdit();
  const ratio = useZoom(ratioText);
  const isOffered = useZoom(offersFullSize);
  if (!canEdit) return null;
  return (
    <>
      {ratio && (
        <span id="ratio" className={styles.ratio}>
          {ratio}
        </span>
      )}
      {isOffered && (
        <button type="button" className={styles.full} onClick={zoomToFullSize}>
          放大到 100%
        </button>
      )}
    </>
  );
}

/** What is shown while there is no photo, or a problem with it. */
function Message({ onChoose }: { onChoose: () => void }) {
  const error = useEditor((state) => state.error);
  const busy = useEditor((state) => state.busy);
  const opening = useDevice((state) => state.busy);
  const problem = useDevice((state) => state.open?.problem ?? null);
  const hasPicture = useEditor((state) => state.size !== null);
  const exporting = useStore(exporter.store, (state) => state.step === 'running');
  // The panel shows how far it is.
  if (exporting) return null;
  if (busy || (opening && !hasPicture)) {
    return (
      <div className={styles.message}>
        <p className={`${styles.card} ${styles.overPhoto}`} role="status">
          處理中…
        </p>
      </div>
    );
  }
  if (error) {
    return (
      <Problem
        code={error.code}
        isOverPhoto={hasPicture}
        detail={`${error.code}：${error.message}`}
        action={<ErrorAction hasPicture={hasPicture} onChoose={onChoose} />}
      />
    );
  }
  if (!problem) return null;
  return <Problem code={problem} action={<DeviceAction problem={problem} onChoose={onChoose} />} />;
}

interface ProblemProps {
  code: ErrorCode;
  isOverPhoto?: boolean;
  /** For a report. */
  detail?: string;
  action: ReactNode;
}

/** The usual text is about photos that wait for their upload. */
const CHOOSE_AGAIN = '調整和步驟都還在。請重新選同一個檔案，就能接著修。';

function Problem({ code, isOverPhoto = false, detail, action }: ProblemProps) {
  const { title, text } = ERROR_TEXTS[code];
  return (
    <div className={styles.message}>
      <div className={`${styles.card} ${isOverPhoto ? styles.overPhoto : ''}`} role="alert">
        <CircleAlert {...ICON} />
        <h2>{title}</h2>
        <p>
          {code === 'DEVICE_FILE_MISSING' ? CHOOSE_AGAIN : text}
          {code === 'INTERNAL' && '如果一直發生，請從選單複製診斷資訊回報。'}
        </p>
        {detail && <p className={styles.detail}>{detail}</p>}
        {action}
      </div>
    </div>
  );
}

/** What helps when a stored photo cannot be edited here and now. */
function DeviceAction({ problem, onChoose }: { problem: ErrorCode; onChoose: () => void }) {
  const id = useDevice((state) => state.open?.id ?? '');
  const [isUpdating, setUpdating] = useState(false);
  const update = async () => {
    setUpdating(true);
    await offline.reopenWithUpdate(() => {
      const { open } = device.state;
      return open?.id === id && open.problem === 'EDITS_TOO_NEW';
    });
    setUpdating(false);
  };
  const [label, act] = (() => {
    if (problem === 'EDITED_ELSEWHERE') return ['在這裡修', () => device.takeOver(id)] as const;
    if (problem === 'EDITS_TOO_NEW') return [isUpdating ? '更新中…' : '重新整理', update] as const;
    if (problem === 'DEVICE_FILE_MISSING') return ['選擇 RAW', onChoose] as const;
    return ['再試一次', () => device.open(id)] as const;
  })();
  return (
    <button type="button" className={styles.primary} disabled={isUpdating} onClick={act}>
      {label}
    </button>
  );
}

function ErrorAction({ hasPicture, onChoose }: { hasPicture: boolean; onChoose: () => void }) {
  const code = useEditor((state) => state.error?.code);
  const hasGpu = useEditor((state) => state.gpu !== null);
  const [label, act] = (() => {
    if (code === 'PARAMS_INVALID') {
      const { params } = editor.state;
      return [
        '改回照片的白平衡',
        () => {
          editor.setParams({ ...params, whiteBalance: { mode: 'asShot' } });
          editor.commit('照片的白平衡');
        },
      ] as const;
    }
    if (!hasGpu) return ['再試一次', () => editor.retry()] as const;
    // The photo from before is still there.
    if (hasPicture) return ['回到照片', () => editor.dismissError()] as const;
    return ['選擇 RAW', onChoose] as const;
  })();
  return (
    <button type="button" className={styles.primary} onClick={act}>
      {label}
    </button>
  );
}
