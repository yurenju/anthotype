import { type ReactNode, useEffect, useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { useCloud } from '../../cloud/api.ts';
import { takeLinkToken, tryCheckLogin, tryJoin, tryLogIn, trySetUp } from '../../cloud/login.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { Store, useStore } from '../../store.ts';
import { ErrorNote } from './ErrorNote.tsx';
import { LoginAgain } from './LoginAgain.tsx';
import { PasskeyButton, useRun } from './PasskeyButton.tsx';
import styles from './login.module.css';

const DEPLOY_GUIDE = 'https://github.com/yurenju/anthotype/blob/main/docs/deploy.md';

// Outside of the components, because reading it also removes it.
const link = new Store<{ token: string | null }>({ token: takeLinkToken() });
// The link can also arrive in a tab that is already open.
addEventListener('hashchange', () => {
  const token = takeLinkToken();
  if (token) link.set({ token });
});

/** Shows its children only to someone who is logged in. */
export function LoginGate({ children }: { children: ReactNode }) {
  const state = useCloud((cloud) => cloud.state);
  const token = useStore(link, (value) => value.token);
  const [error, setError] = useState<AppError | null>(null);
  const [wantsLogin, setWantsLogin] = useState(false);

  const check = async () => {
    const result = await tryCheckLogin();
    setError(result.ok ? null : result.error);
  };
  useEffect(() => {
    void tryCheckLogin().then((result) => {
      if (!result.ok) setError(result.error);
    });
  }, []);

  if (error) {
    return (
      <Screen title="anthotype">
        <ErrorNote error={error} />
        <button type="button" className={styles.secondary} onClick={check}>
          再試一次
        </button>
      </Screen>
    );
  }
  if (state === null) {
    return (
      <Screen title="anthotype">
        <p role="status">連線中…</p>
      </Screen>
    );
  }
  if (token) return <Join token={token} onDone={() => link.set({ token: null })} />;
  switch (state) {
    case 'logged-in':
      return (
        <>
          {children}
          <LoginAgain />
        </>
      );
    case 'setup':
      return <Setup title="第一次設定" />;
    case 'setup-again':
      // A new setup code usually means that all passkeys are lost.
      if (!wantsLogin) return <Setup title="重新設定" onLogin={() => setWantsLogin(true)} />;
      return <LogIn />;
    case 'login':
      return <LogIn />;
    case 'setup-unusable':
      return (
        <Screen title={ERROR_TEXTS.SETUP_CODE_UNUSABLE.title}>
          <p>{ERROR_TEXTS.SETUP_CODE_UNUSABLE.text}</p>
          <button type="button" className={styles.primary} onClick={check}>
            再試一次
          </button>
          <a className={styles.secondary} href={DEPLOY_GUIDE}>
            看部署文件
          </a>
        </Screen>
      );
    case 'wrong-address':
      return (
        <Screen title={ERROR_TEXTS.WRONG_ADDRESS.title}>
          <p>{ERROR_TEXTS.WRONG_ADDRESS.text}</p>
        </Screen>
      );
  }
}

function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className={styles.screen}>
      <div className={styles.column}>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function LogIn() {
  const { running, error, run } = useRun();
  return (
    <Screen title="anthotype">
      <PasskeyButton
        label="用 passkey 登入"
        running={running}
        error={error}
        onClick={() => run(tryLogIn)}
      />
    </Screen>
  );
}

function Setup({ title, onLogin }: { title: string; onLogin?: () => void }) {
  const { running, error, run } = useRun();
  const [code, setCode] = useState('');
  return (
    <Screen title={title}>
      <p>
        {onLogin
          ? '輸入新的設定碼，再建立一把 passkey。舊的 passkey 和登入都會失效，照片不受影響。'
          : '輸入部署時填的設定碼，再建立你的 passkey。之後都用 passkey 登入。'}
      </p>
      <form
        className={styles.column}
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => trySetUp(code));
        }}
      >
        <label className={styles.field}>
          設定碼
          <input
            type="password"
            autoComplete="off"
            required
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
        </label>
        <PasskeyButton label="建立 passkey" running={running} error={error} />
      </form>
      {onLogin && (
        <button type="button" className={styles.secondary} disabled={running} onClick={onLogin}>
          用現有的 passkey 登入
        </button>
      )}
    </Screen>
  );
}

/** What a new device sees after opening its link. */
function Join({ token, onDone }: { token: string; onDone: () => void }) {
  const { running, error, run } = useRun();
  return (
    <Screen title="加入這台裝置">
      <p>在這台裝置建立 passkey，之後就能登入這個圖庫。</p>
      <PasskeyButton
        label="建立 passkey"
        running={running}
        error={error}
        onClick={() =>
          run(async () => {
            const result = await tryJoin(token);
            if (result.ok) onDone();
            return result;
          })
        }
      />
      <button type="button" className={styles.secondary} disabled={running} onClick={onDone}>
        這台已經有 passkey
      </button>
    </Screen>
  );
}
