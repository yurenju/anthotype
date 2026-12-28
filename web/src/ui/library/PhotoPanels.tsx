import { CircleAlert, CloudAlert, CloudCheck, CloudUpload, Download } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { describeError } from '../../errors.ts';
import { describeDay, describeTime } from '../../library/dates.ts';
import {
  describeBytes,
  describeCamera,
  describeExposure,
  describeFormat,
  mergeDetails,
} from '../../library/details.ts';
import { findEditable } from '../../library/edit-status.ts';
import type { ShownFile } from '../../library/files.ts';
import type { Opened } from '../../library/preview-loader.ts';
import { previews } from '../../library/previews.ts';
import { describeEdits, useSyncing } from '../../sync/status.ts';
import { ICON } from '../icon.ts';
import styles from './one-photo.module.css';

const STATES = {
  stored: { Icon: CloudCheck, text: '已備份' },
  waiting: { Icon: CloudUpload, text: '還沒備份' },
  failed: { Icon: CloudAlert, text: '沒有傳上去' },
} as const;

/** Until the files are known, or when they cannot be. */
function Waiting({ opened }: { opened: Opened | undefined }) {
  if (!opened?.error) return <p role="status">載入中…</p>;
  return (
    <>
      <p role="alert">{describeError(opened.error.code)}</p>
      <button type="button" className={styles.again} onClick={previews.retry}>
        再試一次
      </button>
    </>
  );
}

/** How many steps it has, and whether all devices have them. */
function useEdits(opened: Opened | undefined): string | null {
  const edits = opened?.photo?.edits;
  const file = findEditable(opened?.files ?? [], edits?.file)?.hash ?? '';
  const local = useSyncing(({ photos }) => photos?.get(file));
  const problem = useSyncing(({ problems, trouble }) => problems.get(file) ?? trouble);
  // Nothing opens the others.
  return file ? describeEdits(local, edits, problem) : null;
}

interface InfoProps {
  takenAt: number | null;
  opened: Opened | undefined;
}

/** What is known about the photo. What is not known is left out. */
export function InfoPanel({ takenAt, opened }: InfoProps) {
  const files = opened?.files;
  const details = mergeDetails(files?.map(({ details }) => details) ?? []);
  const facts: [name: string, value: ReactNode][] = [
    [
      opened?.hasFileTime ? '檔案時間' : '時間',
      takenAt !== null && `${describeDay(takenAt)} ${describeTime(takenAt)}`,
    ],
    ['相機', describeCamera(details)],
    ['鏡頭', details.lens],
    ['拍攝', describeExposure(details)],
    ['修圖', useEdits(opened)],
  ];
  return (
    <section className={styles.panel} id="photo-panel" aria-label="資訊">
      <h2>資訊</h2>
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
      {files ? (
        <>
          <h3>{files.length > 1 ? `${files.length} 個檔案` : '檔案'}</h3>
          <ul className={styles.files}>
            {files.map((file) => (
              <FileInfo key={file.hash} file={file} />
            ))}
          </ul>
        </>
      ) : (
        <Waiting opened={opened} />
      )}
    </section>
  );
}

function FileInfo({ file: { name, size, details, state } }: { file: ShownFile }) {
  const { Icon, text } = STATES[state];
  const { width, height } = details;
  return (
    <li>
      <strong>{name}</strong>
      <small>
        <span>{describeBytes(size)}</span>
        {width && height ? <span>{`${width} × ${height}`}</span> : null}
        <span>
          <Icon {...ICON} />
          {text}
        </span>
      </small>
    </li>
  );
}

interface OriginalProps {
  opened: Opened | undefined;
  /** The hash of the file that is being asked for. */
  running: string | null;
  /** Why the last download did not start. */
  error: AppError | null;
  onDownload: (file: ShownFile) => void;
}

/** Which file to download, or why there is nothing to download yet. */
export function OriginalPanel({ opened, running, error, onDownload }: OriginalProps) {
  const files = opened?.files;
  return (
    <section className={styles.panel} id="photo-panel" aria-label="原檔">
      <h2>下載原檔</h2>
      {files ? (
        <div className={styles.originals}>
          {files.map((file) => (
            <button
              key={file.hash}
              type="button"
              disabled={file.state !== 'stored' || running !== null}
              onClick={() => onDownload(file)}
            >
              <Download {...ICON} />
              <span>
                {describeFormat(file.name)}，{describeBytes(file.size)}
                <small>
                  {file.state === 'stored'
                    ? file.name
                    : `${STATES[file.state].text}，備份好才能下載`}
                </small>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <Waiting opened={opened} />
      )}
      {error && (
        <p role="alert">
          <CircleAlert {...ICON} /> {describeError(error.code)}
        </p>
      )}
    </section>
  );
}
