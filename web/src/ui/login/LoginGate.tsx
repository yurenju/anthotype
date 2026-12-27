import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { useCloud } from '../../cloud/api.ts';
import { takeLinkToken } from '../../cloud/session.ts';
import { library, useLibrary } from '../../library/library.ts';
import { Store, useStore } from '../../store.ts';
import { ErrorNote } from './ErrorNote.tsx';
import { Screen } from './Screen.tsx';
import styles from './login.module.css';

// Most visits need none of this, so the first photos do not wait for it.
const loadScreens = () => import('./LoginScreens.tsx');
const LoginScreens = lazy(async () => ({ default: (await loadScreens()).LoginScreens }));
const Join = lazy(async () => ({ default: (await loadScreens()).Join }));
const loadLoginAgain = () => import('./LoginAgain.tsx');
const LoginAgain = lazy(async () => ({ default: (await loadLoginAgain()).LoginAgain }));

// Outside of the components, because reading it also removes it.
const link = new Store<{ token: string | null }>({ token: takeLinkToken() });
// The link can also arrive in a tab that is already open.
addEventListener('hashchange', () => {
  const token = takeLinkToken();
  if (token) link.set({ token });
});

/**
 * Shows its children to someone who is logged in, and on a device that has the
 * list of photos since the last login. If that login has ended, the question
 * for the passkey comes over the children.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const state = useCloud((cloud) => cloud.state);
  const expired = useCloud((cloud) => cloud.expired);
  const token = useStore(link, (value) => value.token);
  const hasList = useLibrary((value) => value.list !== null);
  const error = useLibrary((value) => value.error);

  // Without a network, it would be too late to load it.
  useEffect(() => {
    void library.afterFirstScreen.then(loadLoginAgain);
  }, []);

  if (token) {
    return (
      <Suspense fallback={<Waiting />}>
        <Join token={token} onDone={() => link.set({ token: null })} />
      </Suspense>
    );
  }
  if (state === 'logged-in' || (hasList && (state === null || state === 'login'))) {
    return (
      <>
        {children}
        {expired && (
          <Suspense>
            <LoginAgain />
          </Suspense>
        )}
      </>
    );
  }
  if (state !== null) {
    return (
      <Suspense fallback={<Waiting />}>
        <LoginScreens state={state} />
      </Suspense>
    );
  }
  if (!error) return <Waiting />;
  return (
    <Screen title="anthotype">
      <ErrorNote error={error} />
      <button type="button" className={styles.secondary} onClick={library.refresh}>
        再試一次
      </button>
    </Screen>
  );
}

const Waiting = () => (
  <Screen title="anthotype">
    <p role="status">載入中…</p>
  </Screen>
);
