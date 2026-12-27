import { Dialog } from '@base-ui/react/dialog';
import { useCloud } from '../../cloud/api.ts';
import { tryLogIn } from '../../cloud/passkey.ts';
import { PasskeyButton, useRun } from './PasskeyButton.tsx';
import styles from './login.module.css';

/**
 * Asks for the passkey over the page when the login has expired. The page stays
 * as it is, and requests of `tryApi` go on afterwards. It cannot be closed,
 * because nothing else would bring it back.
 */
export function LoginAgain() {
  const expired = useCloud((cloud) => cloud.expired);
  const { running, error, run } = useRun();
  return (
    <Dialog.Root open={expired}>
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup className={styles.dialog}>
          <Dialog.Title className={styles.dialogTitle}>登入已經過期</Dialog.Title>
          <Dialog.Description className={styles.note}>
            再登入一次就會接著做，這一頁的內容都還在。
          </Dialog.Description>
          <PasskeyButton
            label="用 passkey 登入"
            running={running}
            error={error}
            onClick={() => run(tryLogIn)}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
