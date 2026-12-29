import { marking, useMarkHint } from '../../library/marks.ts';
import noteStyles from '../DeviceNotes.module.css';

/** What has just been said about a photo, and taking it back. `className` says where. */
export function MarkHint({ className = '' }: { className?: string | undefined }) {
  const { text, canUndo } = useMarkHint();
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={className}>
      {text && (
        <div className={noteStyles.note} data-plain={!canUndo || undefined}>
          <span>{text}</span>
          {canUndo && (
            <button type="button" onClick={marking.undo}>
              復原
            </button>
          )}
        </div>
      )}
    </div>
  );
}
