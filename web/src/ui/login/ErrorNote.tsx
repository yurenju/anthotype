import { CircleAlert } from 'lucide-react';
import type { AppError } from '../../../../shared/errors.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { ICON } from '../icon.ts';
import styles from './login.module.css';

/** What went wrong, right below the button that can try it again. */
export function ErrorNote({ error }: { error: AppError }) {
  const { title, text } = ERROR_TEXTS[error.code];
  return (
    <div className={styles.error} role="alert">
      <CircleAlert {...ICON} />
      <p>
        <strong>{title}</strong>
        {text}
      </p>
    </div>
  );
}
