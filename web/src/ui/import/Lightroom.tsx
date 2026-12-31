import { Circle, CircleAlert, CircleCheck, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { ERROR_TEXTS } from '../../errors.ts';
import { importer } from '../../import/importer.ts';
import { describeAmount } from '../../library/dates.ts';
import {
  type Choosing,
  lookAtRoots,
  type RootChoice,
  useChoosing,
} from '../../lightroom/chooser.ts';
import { describePlan } from '../../lightroom/describe.ts';
import { isNothingNew, type Plan } from '../../lightroom/plan.ts';
import { ICON } from '../icon.ts';
import { ProgressBar } from '../ProgressBar.tsx';
import { Rows } from './LightroomRows.tsx';
import libraryStyles from '../library/library.module.css';
import barStyles from '../TopBar.module.css';
import styles from './lightroom.module.css';

const { lightroom } = importer;

/** From the choice of the folders until the import begins. */
export function Lightroom() {
  const state = useChoosing();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === 'Escape') lightroom.close();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);
  return (
    <section className={styles.page} aria-label="從 Lightroom 匯入">
      <header className={barStyles.bar}>
        <button
          ref={close}
          type="button"
          className={barStyles.icon}
          aria-label="取消匯入"
          title="取消匯入"
          onClick={lightroom.close}
        >
          <X {...ICON} />
        </button>
        <h1 className={libraryStyles.title}>從 Lightroom 匯入</h1>
      </header>
      {state.plan ? <Ready plan={state.plan} problem={state.problem} /> : <Folders state={state} />}
    </section>
  );
}

const INTRO =
  '把 Lightroom 的照片搬進圖庫，旗標、星等、相簿和轉過的方向也會一起過來。調整不會搬。Lightroom 裡的東西不會改變。';

function Folders({ state }: { state: Choosing }) {
  const { catalog, catalogs, photos, albums, roots, busy, problem, canRetry } = state;
  const isLooking = busy?.with === 'folder';
  const { found, missing, notChosen, canFinish } = lookAtRoots(state);
  const next = roots.find(({ found }) => found === null);
  const isKnown = catalog !== null && busy?.with !== 'library' && !problem;
  return (
    <>
      <main className={styles.main}>
        <p>{INTRO}</p>
        {problem && (
          <Alert title={ERROR_TEXTS[problem].title} text={ERROR_TEXTS[problem].text}>
            {canRetry && (
              <button type="button" onClick={() => void lightroom.retry()}>
                再試一次
              </button>
            )}
          </Alert>
        )}
        {missing > 0 && !busy && (
          <Alert
            title={`有 ${describeAmount(missing)}不在這個資料夾`}
            text={`要找 ${describeAmount(found + missing)}，這裡只找到 ${describeAmount(found)}。可能選錯資料夾，或 Lightroom Classic 還沒下載完。${found > 0 ? '也可以先匯入找到的，之後再匯入一次補上其他的。' : ''}`}
          />
        )}
        <div>
          <Step
            title="目錄檔的資料夾"
            isDone={isKnown}
            isNext={catalog === null && !busy && catalogs.length === 0}
            isDisabled={isLooking}
            onChoose={() => void lightroom.chooseCatalog()}
            isChosen={catalog !== null || catalogs.length > 0}
          >
            {catalog ? (
              <>
                <code>{catalog}</code>
                <br />
                {describeAmount(photos)}照片
                {albums > 0 && `，${albums} 本相簿`}
              </>
            ) : catalogs.length > 0 ? (
              '這個資料夾有好幾個目錄檔，選一個。'
            ) : (
              '選放著 .lrcat 的資料夾，通常在「圖片」裡的 Lightroom。'
            )}
          </Step>
          {catalogs.length > 0 && !catalog && !busy && (
            <ul className={styles.catalogs}>
              {catalogs.map((name) => (
                <li key={name}>
                  <button type="button" onClick={() => void lightroom.readCatalog(name)}>
                    {name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {roots.length === 0 && (
            <Step title="照片的資料夾" isDisabled>
              選好目錄檔之後，會告訴你是哪一個。
            </Step>
          )}
          {roots.map((root) => (
            <Root key={root.id} root={root} isNext={root === next && !busy} isDisabled={!!busy} />
          ))}
        </div>
        <div role="status">{busy && <Busy busy={busy} />}</div>
      </main>
      {canFinish && (
        <footer className={styles.foot}>
          <p>
            {notChosen > 0 &&
              `還有 ${describeAmount(notChosen)}在沒選的資料夾。硬碟現在沒接上的話，可以先略過，之後再匯入一次補上。`}
          </p>
          {/* The next folder comes first when there is one. */}
          <button
            type="button"
            className={next ? undefined : libraryStyles.primary}
            onClick={lightroom.finish}
          >
            {found > 0 ? '先匯入找到的' : '先略過這些照片'}
          </button>
        </footer>
      )}
    </>
  );
}

function Root({ root, ...rest }: { root: RootChoice; isNext: boolean; isDisabled: boolean }) {
  const { id, path, photos, isOptional, found } = root;
  return (
    <Step
      {...rest}
      title="照片的資料夾"
      isDone={found === photos}
      isChosen={found !== null}
      onChoose={() => void lightroom.choosePhotos(id)}
    >
      照目錄檔的紀錄，{describeAmount(photos)}照片在
      <br />
      <code>{path}</code>
      {isOptional && (
        <>
          <br />
          它們已經在圖庫，這次只看方向有沒有轉過，不會再傳一次。
        </>
      )}
    </Step>
  );
}

interface StepProps {
  title: string;
  children: ReactNode;
  isDone?: boolean;
  /** It is what someone has to do now. */
  isNext?: boolean;
  isChosen?: boolean;
  isDisabled?: boolean;
  onChoose?: () => void;
}

function Step({ title, children, isDone, isNext, isChosen, isDisabled, onChoose }: StepProps) {
  const Icon = isDone ? CircleCheck : Circle;
  return (
    <div className={styles.step} data-off={!onChoose || undefined}>
      <Icon {...ICON} />
      <div>
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
      <button
        type="button"
        className={isNext ? libraryStyles.primary : undefined}
        disabled={isDisabled}
        onClick={onChoose}
      >
        {isChosen ? '重選' : '選資料夾'}
      </button>
    </div>
  );
}

const BUSY = {
  catalog: '正在讀目錄檔…',
  library: '正在看哪些照片已經在圖庫…',
  folder: '正在找照片…',
};
function Busy({ busy }: { busy: NonNullable<Choosing['busy']> }) {
  const { done, all } = busy;
  const name = BUSY[busy.with];
  return (
    <>
      {name}
      {all > 0 && <ProgressBar name={name} done={done} all={all} />}
    </>
  );
}

function Alert({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className={styles.alert} role="alert">
      <CircleAlert {...ICON} />
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {children}
    </div>
  );
}

/** What would come over. */
function Ready({ plan, problem }: { plan: Plan; problem: Choosing['problem'] }) {
  const { title, rows, foot } = describePlan(plan);
  const isOver = isNothingNew(plan);
  const main = useRef<HTMLButtonElement>(null);
  // The button that was pressed last is gone.
  useEffect(() => main.current?.focus(), []);
  return (
    <>
      <main className={styles.main}>
        <h2 className={styles.big}>{title}</h2>
        {problem && <Alert {...ERROR_TEXTS[problem]} />}
        <Rows rows={rows} />
      </main>
      <footer className={styles.foot}>
        <p>{foot}</p>
        <button
          ref={main}
          type="button"
          className={libraryStyles.primary}
          onClick={() => void lightroom.start()}
        >
          {isOver ? '完成' : '開始匯入'}
        </button>
      </footer>
    </>
  );
}
