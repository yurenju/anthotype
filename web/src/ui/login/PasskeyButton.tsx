import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { AppError } from '../../../../shared/errors.ts';
import type { Result } from '../../../../shared/result.ts';
import { canUsePasskeys } from '../../cloud/passkey.ts';
import { ICON } from '../icon.ts';
import { ErrorNote } from './ErrorNote.tsx';
import styles from './login.module.css';

const UNSUPPORTED = new AppError({
  code: 'PASSKEY_UNSUPPORTED',
  stage: 'passkey',
  message: 'This browser has no passkeys.',
});

/** Runs something that needs a passkey, and shows how it goes. */
export function useRun() {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const run = async (step: () => Promise<Result<unknown>>) => {
    setRunning(true);
    setError(null);
    const result = await step();
    setRunning(false);
    if (!result.ok) setError(result.error);
  };
  return { running, error, run };
}

interface Props {
  label: string;
  running: boolean;
  error: AppError | null;
  /** Without one, the button submits its form. */
  onClick?: () => void;
}

export function PasskeyButton({ label, running, error, onClick }: Props) {
  if (!canUsePasskeys()) return <ErrorNote error={UNSUPPORTED} />;
  return (
    <>
      <button
        type={onClick ? 'button' : 'submit'}
        className={styles.primary}
        disabled={running}
        onClick={onClick}
      >
        <KeyRound {...ICON} />
        {running ? '等待 passkey…' : label}
      </button>
      {error && <ErrorNote error={error} />}
    </>
  );
}
