import { type ReactNode, useEffect } from 'react';
import { AppError } from '../../../../shared/errors.ts';
import { maySeePhotos, showsLogin, useCloud } from '../../cloud/api.ts';
import { putLinkTokenBack, takeLinkToken } from '../../cloud/session.ts';
import { useEditing } from '../../library/edit-status.ts';
import { library, useLibrary } from '../../library/library.ts';
import { Store, useStore } from '../../store.ts';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import { ErrorNote } from './ErrorNote.tsx';
import { Screen } from './Screen.tsx';
import styles from './login.module.css';

// Most visits need none of this, so the first photos do not wait for it.
const loadScreens = () => import('./LoginScreens.tsx');
const LoginScreens = laterPart(async () => (await loadScreens()).LoginScreens);
const Join = laterPart(async () => (await loadScreens()).Join);
const LoginAgain = laterPart(async () => (await import('./LoginAgain.tsx')).LoginAgain);
const NOT_LOADED = new AppError({ code: 'PROGRAM_NOT_LOADED', stage: 'login', message: '' });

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
  const isEditing = useEditing(({ step }) => step === 'open');
  const asks = useCloud((cloud) => showsLogin(cloud, isEditing));
  const token = useStore(link, (value) => value.token);
  const hasList = useLibrary((value) => value.list !== null);
  const error = useLibrary((value) => value.error);

  // Without a network, it would be too late to load it.
  useEffect(() => {
    void library.afterFirstScreen.then(LoginAgain.load);
  }, []);

  if (token) {
    return (
      <Later
        part={Join}
        props={{ token, onDone: () => link.set({ token: null }) }}
        onReopen={() => putLinkTokenBack(token)}
        fallback={<Waiting />}
        problem={(retry) => <Failed error={NOT_LOADED} onRetry={retry} />}
      />
    );
  }
  if (maySeePhotos(state, hasList)) {
    return (
      <>
        {children}
        {asks && <Later part={LoginAgain} props={{}} />}
      </>
    );
  }
  if (state !== null && state !== 'logged-in') {
    return (
      <Later
        part={LoginScreens}
        props={{ state }}
        fallback={<Waiting />}
        problem={(retry) => <Failed error={NOT_LOADED} onRetry={retry} />}
      />
    );
  }
  return error ? <Failed error={error} onRetry={library.refresh} /> : <Waiting />;
}

const Failed = ({ error, onRetry }: { error: AppError; onRetry: () => void }) => (
  <Screen title="anthotype">
    <ErrorNote error={error} />
    <button type="button" className={styles.secondary} onClick={onRetry}>
      再試一次
    </button>
  </Screen>
);

const Waiting = () => (
  <Screen title="anthotype">
    <p role="status">載入中…</p>
  </Screen>
);
