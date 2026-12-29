import { useEffect, useRef } from 'react';
import { editor, useEditor } from '../../app.ts';
import { useEditing } from '../../library/edit-status.ts';
import { inOrder, labelFiles, thumbOfFile } from '../../library/file-thumbs.ts';
import { useLibrary } from '../../library/library.ts';
import { looks, useOwnLooks } from '../../library/looks.ts';
import { useOpened } from '../../library/previews.ts';
import { sameParams } from '../../params.ts';
import styles from './FileThumbs.module.css';

interface Props {
  id: string;
  onSwitch: (hash: string) => void;
}

/** The files of a photo that can be edited. Nothing when there is only one. */
export function FileThumbs({ id, onSwitch }: Props) {
  const opened = useOpened().get(id);
  const local = useLibrary((state) => state.local.get(id)?.thumbnail ?? null);
  const own = useOwnLooks(id);
  const current = useEditing(({ file }) => file);
  const next = useEditing(({ switching }) => switching?.hash ?? null);
  const isEdited = useEditor(({ params, history }) => {
    const [first] = history.steps;
    return first !== undefined && !sameParams(params, first.params);
  });
  const isHidden = useEditor(() => editor.isChanging);
  const files = inOrder(opened?.files ?? []);
  const hashes = files.map(({ hash }) => hash).join();
  useEffect(() => void looks.open(id), [id, hashes]);
  if (files.length < 2) return null;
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
        const thumb = thumbOfFile(id, opened?.photo ?? null, hash, own.get(hash), local);
        const hasEdits = hash === current ? isEdited : thumb.isEdited;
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
  return <img key={key} ref={element} {...src} alt="" draggable={false} />;
}
