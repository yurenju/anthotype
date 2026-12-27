import { CircleAlert, CircleCheck, CloudAlert, CloudUpload, ImageOff, Import } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { ErrorCode } from '../../../../shared/errors.ts';
import { describeError, ERROR_TEXTS } from '../../errors.ts';
import { withImporter } from '../../import/load.ts';
import {
  type Copying,
  type ImportStatus as Status,
  type Uploading,
  useImports,
} from '../../import/status.ts';
import { useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import { Popup } from '../Popup.tsx';
import barStyles from '../TopBar.module.css';
import styles from './import.module.css';

const isPhone = matchMedia('(pointer: coarse)').matches;

// The program for imports may be what did not load, so nothing here may need it.
const startImporter = () => void withImporter((importer) => importer.start());
const retryCopying = () => void withImporter((importer) => importer.retryCopying());
const dismissMissed = () => void withImporter((importer) => importer.dismissMissed());
const pause = () => void withImporter((importer) => importer.pause());
const resume = () => void withImporter((importer) => importer.resume());
const retryUploads = () => void withImporter((importer) => importer.retry());

/** Starts open, because it only loads when someone presses the button. */
export function CloudPanel({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Popup
      trigger={trigger}
      className={barStyles.button}
      title="備份"
      align="end"
      open={open}
      onOpenChange={setOpen}
    >
      <Progress />
    </Popup>
  );
}

function Progress() {
  const copying = useImports((status) => status.copying);
  const missed = useImports((status) => status.missed);
  const problem = useImports((status) => status.problem);
  const uploading = useImports((status) => status.uploading);
  const isWaiting = uploading !== null && uploading.photosDone < uploading.photos;
  const isCopying = copying?.running ?? false;
  return (
    <>
      {problem && (
        <Problem
          icon={<CloudAlert {...ICON} />}
          title="不知道這台裝置上還有沒有照片等著上傳"
          files={[{ name: '', code: problem }]}
          actions={[['再試一次', startImporter]]}
        />
      )}
      {!isCopying && missed.length > 0 && <Missed missed={missed} />}
      {copying && (isCopying || (isWaiting && missed.length === 0)) && <Copy copying={copying} />}
      {uploading?.busy && <Upload uploading={uploading} isCopying={isCopying} />}
      {uploading?.failed.length ? (
        <Problem
          icon={<CloudAlert {...ICON} />}
          title={`${uploading.failed.length} 個檔案沒有傳上去`}
          files={uploading.failed}
          note={describePlace(uploading.failed)}
          actions={[['再試一次', retryUploads]]}
        />
      ) : null}
      {!isCopying && !missed.length && uploading && !isWaiting && <Done />}
      {uploading?.withoutImages.length ? (
        <Problem
          icon={<ImageOff {...ICON} />}
          title={`${uploading.withoutImages.length} 張照片缺縮圖或預覽圖`}
          files={uploading.withoutImages}
          note="它們的原檔已經在雲端，不受影響。"
          actions={[['再試一次', retryUploads]]}
        />
      ) : null}
      {uploading && <Notes uploading={uploading} />}
      {isCopying || uploading?.busy ? (
        <p className={styles.note}>
          {isCopying
            ? '匯入完之前，請不要關掉這一頁。'
            : isPhone
              ? '上傳時請讓這一頁開著。關掉的話，下次打開會接著傳。'
              : '關掉這一頁也沒關係，下次打開會接著傳。'}
        </p>
      ) : null}
    </>
  );
}

/** What someone may wonder about, but nothing is wrong. */
function Notes({ uploading }: { uploading: Uploading }) {
  const { duplicates, waitingDuplicates, imagesLater } = uploading;
  return (
    <>
      {duplicates.length > 0 && (
        <p className={styles.note}>
          {duplicates.length} 個檔案的內容已經在圖庫，沒有再傳一次：{nameSome(duplicates)}
        </p>
      )}
      {waitingDuplicates.length > 0 && (
        <p className={styles.note}>
          {waitingDuplicates.length} 個檔案的內容已經在這台裝置上，還沒上傳，沒有再存一次：
          {nameSome(waitingDuplicates)}
        </p>
      )}
      {imagesLater > 0 && (
        <p className={styles.note}>
          {imagesLater}{' '}
          個檔案的縮圖和預覽圖還沒做，因為程式沒有載入。原檔照樣會備份，圖之後會自動再做，也可以重新整理頁面。
        </p>
      )}
    </>
  );
}

/** Only the card has them, so nothing here may sound as if it could be erased. */
function Missed({ missed }: { missed: Status['missed'] }) {
  const canRetry = useImports((status) => status.canRetry);
  const place = isPhone
    ? '它們只在原本的地方，先不要刪。'
    : '它們只在原本的地方，先不要清空記憶卡。';
  return (
    <Problem
      icon={<CircleAlert {...ICON} />}
      title={`${missed.length} 個檔案沒有匯入`}
      files={missed}
      note={canRetry ? place : `${place}要匯入的話，請再選一次這些檔案。`}
      actions={[
        ...(canRetry ? [['再試一次', retryCopying] satisfies Action] : []),
        ['知道了', dismissMissed],
      ]}
    />
  );
}

/** Never claims a copy that the browser has lost. */
function describePlace(failed: Uploading['failed']): string | null {
  const lost = failed.filter(({ code }) => code === 'DEVICE_FILE_MISSING').length;
  if (lost === failed.length) return null;
  return lost > 0 ? '其他的還在這台裝置上。' : '它們還在這台裝置上。';
}

const NAMES_SHOWN = 3;
function nameSome(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join('、');
  return names.length > NAMES_SHOWN ? `${shown}，還有 ${names.length - NAMES_SHOWN} 個` : shown;
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.row}>
      {icon}
      {children}
    </div>
  );
}

function Bar({ name, done, all }: { name: string; done: number; all: number }) {
  const percent = all > 0 ? Math.min(100, (done / all) * 100) : 0;
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}

/** From where the files were to this device. */
function Copy({ copying }: { copying: Copying }) {
  const { running, photos, photosDone, bytes, bytesDone } = copying;
  const name = isPhone ? '存到這支手機' : '複製到這台電腦';
  if (running) {
    return (
      <Row icon={<Import {...ICON} />}>
        <div>
          {name}
          <Bar name={name} done={bytesDone} all={bytes} />
          <p>
            {photosDone} / {photos}
            {!isPhone && '，先不要拔記憶卡'}
          </p>
        </div>
      </Row>
    );
  }
  return (
    <Row icon={<CircleCheck {...ICON} />}>
      <div>
        {name}
        {/* The browser could still lose this copy, so a card is not empty yet. */}
        <p>{isPhone ? '完成' : '完成，可以拔掉記憶卡了。全部備份好之前，先不要清空它。'}</p>
      </div>
    </Row>
  );
}

function Upload({ uploading, isCopying }: { uploading: Uploading; isCopying: boolean }) {
  const paused = useImports((status) => status.paused);
  const { photos, photosDone, bytes, bytesDone, minutesLeft, trouble } = uploading;
  const time =
    paused || isCopying || trouble || minutesLeft === null ? '' : `，大約還要 ${minutesLeft} 分鐘`;
  return (
    <Row icon={<CloudUpload {...ICON} />}>
      <div>
        上傳到雲端
        <Bar name="上傳到雲端" done={bytesDone} all={bytes} />
        <p>
          {photosDone} / {photos}
          {paused ? '，已經暫停' : time}
        </p>
        {trouble && !paused && <p role="status">{describeTrouble(trouble)}</p>}
      </div>
      <button type="button" onClick={paused ? resume : pause}>
        {paused ? '繼續' : '暫停'}
      </button>
    </Row>
  );
}

const describeTrouble = (code: ErrorCode): string =>
  code === 'OFFLINE'
    ? '連不到伺服器，連上後會接著傳。等著上傳的檔案還在這台裝置上。'
    : `${ERROR_TEXTS[code].title}，之後會自動再試。等著上傳的檔案還在這台裝置上。`;

type Action = [name: string, run: () => void];
interface ProblemProps {
  icon: ReactNode;
  title: string;
  files: readonly { name: string; code: ErrorCode }[];
  note?: string | null;
  actions: Action[];
}
function Problem({ icon, title, files, note, actions }: ProblemProps) {
  const names = files.map(({ name }) => name).filter(Boolean);
  const reasons = [...new Set(files.map(({ code }) => code))];
  return (
    <Row icon={icon}>
      <div role="alert">
        {title}
        {names.length > 0 && <p>{nameSome(names)}</p>}
        {reasons.map((code) => (
          <p key={code}>{describeError(code)}</p>
        ))}
        {note && <p>{note}</p>}
      </div>
      <div className={styles.actions}>
        {actions.map(([name, run]) => (
          <button key={name} type="button" onClick={run}>
            {name}
          </button>
        ))}
      </div>
    </Row>
  );
}

/** Nothing waits here. */
function Done() {
  const photos = useLibrary(({ list }) => list?.length ?? 0);
  const isConfirmed = useLibrary((state) => state.confirmed);
  const error = useLibrary((state) => state.error);
  const elsewhere = useLibrary((state) => state.waitingElsewhere);
  const failed = useImports(({ uploading }) => uploading?.failed.length ?? 0);
  if (failed) return null;
  if (!isConfirmed) {
    const text = error
      ? `${ERROR_TEXTS[error.code].title}，現在不能確認是不是每一張都已經備份。`
      : '正在確認圖庫裡的照片…';
    return <p className={styles.note}>{text}</p>;
  }
  if (elsewhere) {
    return (
      <Row icon={<CloudUpload {...ICON} />}>
        <div>
          {elsewhere} 張照片還沒備份
          <p>它們的原檔在另一台裝置上。在那台裝置打開圖庫，就會接著傳。</p>
        </div>
      </Row>
    );
  }
  return (
    <Row icon={<CircleCheck {...ICON} />}>
      <div>
        所有照片都備份好了
        <p>{photos.toLocaleString('en-US')} 張照片的原檔都在雲端</p>
      </div>
    </Row>
  );
}
