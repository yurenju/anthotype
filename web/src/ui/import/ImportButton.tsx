import { Import } from 'lucide-react';
import { lazy, Suspense, useRef, useState } from 'react';
import { ICON } from '../icon.ts';
import barStyles from '../TopBar.module.css';

const loadImporter = () => import('../../import/importer.ts');
const Sources = lazy(async () => ({ default: (await import('./Sources.tsx')).Sources }));

/**
 * Chrome on Android shows no DNG inside a folder, so there is no choice there.
 * A computer has a mouse, even when its screen can be touched.
 */
const canChooseFolders = (): boolean =>
  matchMedia('(any-pointer: fine)').matches && !/android/i.test(navigator.userAgent);

/** `isMain`: the one thing to do in an empty library. */
export function ImportButton({ isMain, className }: { isMain?: boolean; className?: string }) {
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [asks, setAsks] = useState(false);
  const choose = async (input: HTMLInputElement) => {
    const chosen = [...(input.files ?? [])];
    // Otherwise nothing happens when someone chooses the same files again.
    input.value = '';
    if (chosen.length) await (await loadImporter()).importer.choose(chosen);
  };
  const trigger = isMain ? (
    '選擇照片'
  ) : (
    <>
      <Import {...ICON} />
      匯入
    </>
  );
  const style = isMain ? className : barStyles.button;
  const button = (
    <button
      type="button"
      className={style}
      onClick={() => (canChooseFolders() ? setAsks(true) : files.current?.click())}
    >
      {trigger}
    </button>
  );
  return (
    <>
      {/* No `accept`: Android would hide RAW files. */}
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="要匯入的檔案"
        onChange={(event) => void choose(event.currentTarget)}
      />
      <input
        ref={folder}
        type="file"
        webkitdirectory=""
        hidden
        aria-label="要匯入的資料夾"
        onChange={(event) => void choose(event.currentTarget)}
      />
      {asks ? (
        <Suspense fallback={button}>
          <Sources
            trigger={trigger}
            className={style}
            onFiles={() => files.current?.click()}
            onFolder={() => folder.current?.click()}
          />
        </Suspense>
      ) : (
        button
      )}
    </>
  );
}
