import { CircleAlert } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { ERROR_TEXTS } from '../errors.ts';
import { ICON } from './icon.ts';
import styles from './PhotoView.module.css';

interface Props {
  /** What is not lost. */
  text: string;
  onBug: (error: unknown) => void;
  children: ReactNode;
}

/** Catches bugs in the components. Without it, React would leave an empty page. */
export class CrashGuard extends Component<Props, { crashed: boolean }> {
  override state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onBug(error);
  }

  override render() {
    if (!this.state.crashed) return this.props.children;
    const { title } = ERROR_TEXTS.INTERNAL;
    return (
      <main className={styles.message}>
        <div className={styles.card} role="alert">
          <CircleAlert {...ICON} />
          <h2>{title}</h2>
          <p>{this.props.text}</p>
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
