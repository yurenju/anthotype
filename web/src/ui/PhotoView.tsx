import { CircleAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { editor, exporter, useCanEdit, useEditor, useToast } from '../app.ts';
import { isCropping } from '../crop-editing.ts';
import { isPulling, useCurveEditing } from '../curve-editing.ts';
import { ERROR_TEXTS } from '../errors.ts';
import { useStore } from '../store.ts';
import { offersFullSize, ratioText, useZoom, zoomToFullSize } from '../zoom.ts';
import { CropFrame } from './CropFrame.tsx';
import { ICON } from './icon.ts';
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
  usePhotoGestures(stage, photo, padding, !cropping);
  useEffect(() => {
    if (photo.current) editor.attach(photo.current);
  }, []);
  const toast = useToast();
  const pulling = useCurveEditing(isPulling);
  return (
    <main ref={stage} id="view" className={`${styles.stage} ${pulling ? styles.pulling : ''}`}>
      <div ref={photo} className={styles.photo} />
      {cropping && <CropFrame stageRef={stage} photoRef={photo} padding={cropPadding} />}
      {!cropping && <Zoom />}
      <Message onChoose={onChoose} />
      <div role="status">{toast && <span className={styles.toast}>{toast}</span>}</div>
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

/** What is shown when there is no photo, or a problem with it. */
function Message({ onChoose }: { onChoose: () => void }) {
  const error = useEditor((state) => state.error);
  const busy = useEditor((state) => state.busy);
  const hasPicture = useEditor((state) => state.size !== null);
  const exporting = useStore(exporter.store, (state) => state.step === 'running');
  // The panel shows how far it is.
  if (exporting) return null;
  if (busy) {
    return (
      <div className={styles.message}>
        <p className={`${styles.card} ${styles.overPhoto}`} role="status">
          處理中…
        </p>
      </div>
    );
  }
  if (!error && hasPicture) return null;
  if (!error) {
    return (
      <div className={styles.message}>
        <div className={styles.card}>
          <h2>選一張 RAW 開始</h2>
          <p>照片只在這台裝置上處理，重新整理就會清空。</p>
          <button type="button" className={styles.primary} onClick={onChoose}>
            選擇 RAW
          </button>
        </div>
      </div>
    );
  }
  const { title, text } = ERROR_TEXTS[error.code];
  return (
    <div className={styles.message}>
      <div className={`${styles.card} ${hasPicture ? styles.overPhoto : ''}`} role="alert">
        <CircleAlert {...ICON} />
        <h2>{title}</h2>
        <p>
          {text}
          {error.code === 'INTERNAL' && '如果一直發生，請從選單複製診斷資訊回報。'}
        </p>
        <p className={styles.detail}>
          {error.code}：{error.message}
        </p>
        <ErrorAction hasPicture={hasPicture} onChoose={onChoose} />
      </div>
    </div>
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
