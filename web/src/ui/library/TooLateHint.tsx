import { describeTooLate, tooLate } from '../../outbox/too-late.ts';
import { useStore } from '../../store.ts';
import noteStyles from '../DeviceNotes.module.css';

/** That photos did not come back from the trash. It stays until someone has read it. */
export function TooLateHint({ className = '' }: { className?: string | undefined }) {
  const photos = useStore(tooLate, (state) => state.photos);
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={className}>
      {photos > 0 && (
        <div className={noteStyles.note}>
          <span>{describeTooLate(photos)}</span>
          <button type="button" onClick={() => tooLate.set({ photos: 0 })}>
            知道了
          </button>
        </div>
      )}
    </div>
  );
}
