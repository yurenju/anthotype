import { Trash2, X } from 'lucide-react';
import { device, useDevice } from '../app.ts';
import { bytesOf } from '../device/list.ts';
import { describeBytes } from '../library/details.ts';
import { ICON } from './icon.ts';
import styles from './DeviceList.module.css';
import barStyles from './TopBar.module.css';

/** The button that started it is gone. */
const focus = (button: HTMLButtonElement | null) => button?.focus();

/** Instead of the usual bar, while someone selects photos. */
export function SelectionBar() {
  const amount = useDevice((state) => state.picks?.size ?? 0);
  const isAll = useDevice((state) => state.photos?.length === state.picks?.size);
  return (
    <header className={barStyles.bar}>
      <button
        type="button"
        className={barStyles.icon}
        ref={focus}
        aria-label="取消選取"
        title="取消選取"
        onClick={device.stopPicking}
      >
        <X {...ICON} />
      </button>
      <h1 className={styles.title}>
        <span role="status">{amount > 0 ? `選了 ${amount} 張` : '選擇照片'}</span>
      </h1>
      <button type="button" onClick={device.pickAll}>
        {isAll ? '全部不選' : '全選'}
      </button>
    </header>
  );
}

/** What deleting them would bring. */
export function SelectionFoot() {
  const picks = useDevice((state) => state.picks);
  const photos = useDevice((state) => state.photos);
  const isBusy = useDevice((state) => state.busy);
  const missing = useDevice((state) => (state.waiting === null ? null : state.missing));
  const bytes = bytesOf(photos?.filter(({ id }) => picks?.has(id)) ?? []);
  return (
    <div className={styles.selection}>
      <p>{describeRoom(bytes, missing)}</p>
      <button type="button" disabled={isBusy || !picks?.size} onClick={device.deletePicked}>
        <Trash2 {...ICON} />
        刪除
      </button>
    </div>
  );
}

function describeRoom(bytes: number, missing: number | null): string {
  const still = Math.max(0, (missing ?? 0) - bytes);
  const need = still > 0 ? `還差 ${describeBytes(still)}` : null;
  if (bytes === 0) return need ?? '調整和步驟也會一起刪掉';
  return [`可以空出 ${describeBytes(bytes)}`, need].filter(Boolean).join('，');
}
