import { Dialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { tryMakeLink } from '../../cloud/passkey.ts';
import { ICON } from '../icon.ts';
import { PasskeyButton, useRun } from './PasskeyButton.tsx';
import styles from './login.module.css';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** Makes a link with which another device gets its own passkey. */
export function AddDevice({ open, onClose }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup className={styles.dialog}>
          <Dialog.Title className={styles.dialogTitle}>新增裝置</Dialog.Title>
          <Dialog.Close className={styles.close} aria-label="關閉" title="關閉">
            <X {...ICON} />
          </Dialog.Close>
          {/* Gone after closing, so nobody finds an old link here. */}
          <Steps />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Steps() {
  const { running, error, run } = useRun();
  const [link, setLink] = useState<{ url: string; expiresInMs: number } | null>(null);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => {
      setLink(null);
      setExpired(true);
    }, link.expiresInMs);
    return () => clearTimeout(timer);
  }, [link]);

  if (link) return <Link url={link.url} />;
  return (
    <>
      <p className={styles.note} role={expired ? 'status' : undefined}>
        {expired
          ? '剛才的連結過期了，可以再產生一個。'
          : '先驗證一次 passkey，再給你一個連結，在另一台裝置上打開。'}
      </p>
      <PasskeyButton
        label="驗證並產生連結"
        running={running}
        error={error}
        onClick={() =>
          run(async () => {
            const made = await tryMakeLink();
            if (made.ok) setLink(made.value);
            return made;
          })
        }
      />
    </>
  );
}

const isPhone = matchMedia('(pointer: coarse)').matches;

function Link({ url }: { url: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = () =>
    navigator.clipboard.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  // Closing the share sheet counts as a failure, which needs no message.
  const share = () => navigator.share({ url }).catch(() => {});
  const canShare = isPhone && 'share' in navigator;
  return (
    <>
      <p className={styles.note}>
        在另一台裝置上打開這個連結。10
        分鐘內有效，只能用一次。拿到連結的人就能看你的圖庫，所以只傳給自己。
      </p>
      <input
        className={styles.link}
        readOnly
        aria-label="新增裝置的連結"
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      {canShare && (
        <button type="button" className={styles.primary} onClick={share}>
          分享
        </button>
      )}
      <button type="button" className={canShare ? styles.secondary : styles.primary} onClick={copy}>
        複製連結
      </button>
      <p className={styles.note} role="status">
        {copied !== null && (copied ? '已複製' : '不能自動複製，請選取上面的連結。')}
      </p>
    </>
  );
}
