import { useEffect, useRef } from 'react';
import { useIsInTrash } from '../../library/address.ts';
import { filesToSwitch, labelFiles, thumbOfFile } from '../../library/file-thumbs.ts';
import { useLibrary } from '../../library/library.ts';
import { looks, useOwnLooks } from '../../library/looks.ts';
import { useOpened } from '../../library/previews.ts';
import { plain } from '../../library/viewing.ts';
import { useStore } from '../../store.ts';
import styles from './FileThumbs.module.css';

interface Props {
  id: string;
  /** The hashes of the file that is shown, and of the one that is on its way. */
  current: string | null;
  next: string | null;
  /** What is known better about the current one than about the others. */
  isEdited?: boolean;
  /** Someone wants to see the photo below them. */
  isHidden?: boolean;
  onSwitch: (hash: string) => void;
}

/** The files of a photo that someone can look at and edit, see `filesToSwitch`. */
export function FileThumbs({ id, current, next, isEdited, isHidden, onSwitch }: Props) {
  const opened = useOpened().get(id);
  const local = useLibrary((state) => state.local.get(id)?.thumbnail ?? null);
  const own = useOwnLooks(id);
  const made = useStore(plain.store, ({ made }) => made);
  const files = filesToSwitch(opened?.files, useIsInTrash());
  const hashes = files.map(({ hash }) => hash).join();
  useEffect(() => void looks.open(id), [id, hashes]);
  if (files.length === 0) return null;
  const labels = labelFiles(files);
  return (
    <div
      className={styles.files}
      role="group"
      aria-label="檔案"
      data-files=""
      data-hidden={isHidden || undefined}
    >
      {files.map(({ hash, name }, index) => {
        const thumb = thumbOfFile(
          ...([id, opened?.photo ?? null, hash, own.get(hash), local] as const),
          made.get(hash),
        );
        const hasEdits = (hash === current ? isEdited : null) ?? thumb.isEdited;
        return (
          <button
            key={hash}
            type="button"
            title={name}
            aria-pressed={hash === current}
            aria-busy={hash === next || undefined}
            onClick={() => onSwitch(hash)}
          >
            <Thumb image={thumb.image} />
            {labels[index]}
            {hasEdits && <i className={styles.dot} role="img" aria-label="修過" />}
          </button>
        );
      })}
    </div>
  );
}

function Thumb({ image }: { image: Blob | string | null }) {
  const element = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!element.current || !(image instanceof Blob)) return;
    const url = URL.createObjectURL(image);
    element.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image]);
  if (!image) return <span className={styles.none} />;
  const src = image instanceof Blob ? {} : { src: image };
  // Another element each time, or React would not know what the last one shows.
  const key = image instanceof Blob ? 'blob' : image;
  return <img key={key} ref={element} {...src} alt="" draggable={false} fetchPriority="low" />;
}
