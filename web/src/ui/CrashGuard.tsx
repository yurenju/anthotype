import { CircleAlert } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { editor } from '../app.ts';
import { ERROR_TEXTS } from '../errors.ts';
import { ICON } from './icon.ts';
import styles from './PhotoView.module.css';

/**
 * Catches bugs in the components. Without it, React would leave an empty page.
 * The photo and the edits are not part of the components, so they are kept.
 */
export class CrashGuard extends Component<{ children: ReactNode }, { crashed: boolean }> {
  override state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  override componentDidCatch(error: unknown) {
    editor.recordBug(error);
  }

  override render() {
    if (!this.state.crashed) return this.props.children;
    const { title } = ERROR_TEXTS.INTERNAL;
    return (
      <main className={styles.message}>
        <div className={styles.card} role="alert">
          <CircleAlert {...ICON} />
          <h2>{title}</h2>
          <p>照片和調整還在，可以重新打開畫面。</p>
          <button
            type="button"
            className={styles.primary}
            onClick={() => this.setState({ crashed: false })}
          >
            再試一次
          </button>
        </div>
      </main>
    );
  }
}
