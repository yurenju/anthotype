import { describeHint, type Hint } from '../../offline/describe-update.ts';
import { updater, useUpdate } from '../../offline/updates.ts';
import noteStyles from '../DeviceNotes.module.css';

const BUTTONS: Record<Hint['buttons'][number], [label: string, act: () => unknown]> = {
  update: ['更新', updater.update],
  hide: ['先不要', updater.hide],
  cancel: ['取消', updater.cancel],
  dismiss: ['知道了', updater.dismiss],
};

/** That there is a new version, and how far the update is. `className` says where. */
export function UpdateHint({ className = '' }: { className?: string | undefined }) {
  const hint = describeHint(
    useUpdate((state) => state),
    __COMMIT__,
  );
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={className}>
      {hint && (
        <div className={noteStyles.note} data-plain={hint.buttons.length === 0 || undefined}>
          <span>{hint.text}</span>
          {hint.buttons.map((button) => {
            const [label, act] = BUTTONS[button];
            return (
              <button key={button} type="button" onClick={() => void act()}>
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
