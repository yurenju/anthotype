import type { ReactNode } from 'react';
import styles from './login.module.css';

/** One thing in the middle of the page. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className={styles.screen}>
      <div className={styles.column}>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}
