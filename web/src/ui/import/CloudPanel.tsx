import { CircleAlert, CircleCheck, CloudAlert, CloudUpload, Import } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { ErrorCode } from '../../../../shared/errors.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { importer } from '../../import/importer.ts';
import { type Copying, type Uploading, useImports } from '../../import/status.ts';
import { useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import { Popup } from '../Popup.tsx';
import { useWaitingElsewhere } from './CloudButton.tsx';
import barStyles from '../TopBar.module.css';
import styles from './import.module.css';

const isPhone = matchMedia('(pointer: coarse)').matches;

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
  const uploading = useImports((status) => status.uploading);
  const isWaiting = uploading !== null && uploading.photosDone < uploading.photos;
  const duplicates = [...(copying?.duplicates ?? []), ...(uploading?.duplicates ?? [])];
  return (
    <>
      {copying && (copying.running || isWaiting || copying.missed.length > 0) && (
        <Copy copying={copying} />
      )}
      {uploading?.busy && <Upload uploading={uploading} isCopying={copying?.running ?? false} />}
      {uploading?.failed.length ? (
        <Problem
          icon={<CloudAlert {...ICON} />}
          title={`${uploading.failed.length} 個檔案沒有傳上去`}
          files={uploading.failed}
          note={describePlace(uploading.failed)}
          action="重試"
          onAction={importer.retry}
        />
      ) : null}
      {!copying?.running && !copying?.missed.length && uploading && !isWaiting && <Done />}
      {duplicates.length > 0 && (
        <p className={styles.note}>
          {duplicates.length} 個檔案的內容已經在圖庫，沒有再傳一次：{nameSome(duplicates)}
        </p>
      )}
      {copying?.running || uploading?.busy ? (
        <p className={styles.note}>
          {isPhone
            ? '上傳時請讓這一頁開著。關掉的話，下次打開會接著傳。'
            : copying?.running
              ? '匯入完之前，請不要關掉這一頁。'
              : '關掉這一頁也沒關係，下次打開會接著傳。'}
        </p>
      ) : null}
    </>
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
  const { running, photos, photosDone, bytes, bytesDone, missed } = copying;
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
  if (missed.length > 0) {
    return (
      <Problem
        icon={<CircleAlert {...ICON} />}
        title={`${missed.length} 個檔案沒有匯入`}
        files={missed}
        note={isPhone ? '它們只在原本的地方，先不要刪。' : '它們只在原本的地方，先不要清空記憶卡。'}
        action="再試一次"
        onAction={importer.retryCopying}
      />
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
      <button type="button" onClick={paused ? importer.resume : importer.pause}>
        {paused ? '繼續' : '暫停'}
      </button>
    </Row>
  );
}

const describeTrouble = (code: ErrorCode): string =>
  code === 'OFFLINE'
    ? '連不到伺服器，連上後會接著傳。檔案都還在這台裝置上。'
    : `${ERROR_TEXTS[code].title}，之後會自動再試。檔案都還在這台裝置上。`;

interface ProblemProps {
  icon: ReactNode;
  title: string;
  files: readonly { name: string; code: ErrorCode }[];
  note: string | null;
  action: string;
  onAction: () => void;
}
function Problem({ icon, title, files, note, action, onAction }: ProblemProps) {
  const reasons = [...new Set(files.map(({ code }) => code))];
  return (
    <Row icon={icon}>
      <div role="alert">
        {title}
        <p>{nameSome(files.map(({ name }) => name))}</p>
        {reasons.map((code) => (
          <p key={code}>
            {ERROR_TEXTS[code].title}。{ERROR_TEXTS[code].text}
          </p>
        ))}
        {note && <p>{note}</p>}
      </div>
      <button type="button" onClick={onAction}>
        {action}
      </button>
    </Row>
  );
}

/** Nothing waits here. */
function Done() {
  const photos = useLibrary(({ list }) => list?.length ?? 0);
  const isKnown = useLibrary(({ list, missing }) => list !== null && missing.length === 0);
  const elsewhere = useWaitingElsewhere();
  const failed = useImports(({ uploading }) => uploading?.failed.length ?? 0);
  if (failed) return null;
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
  if (!isKnown) return <p className={styles.note}>正在確認圖庫裡的照片…</p>;
  return (
    <Row icon={<CircleCheck {...ICON} />}>
      <div>
        所有照片都備份好了
        <p>{photos.toLocaleString('en-US')} 張照片的原檔都在雲端</p>
      </div>
    </Row>
  );
}
