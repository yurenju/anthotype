import { Popover } from '@base-ui/react/popover';
import type { ReactNode } from 'react';
import styles from './popup.module.css';

interface Props {
  /** What the button shows. */
  trigger: ReactNode;
  className: string | undefined;
  title: string;
  align: 'start' | 'end';
  /** What is behind the button has an effect now. */
  isActive?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

/** A button in the top bar with a list below it. */
export function Popup(props: Props) {
  const { trigger, className, title, align, isActive, open, onOpenChange, children } = props;
  return (
    <Popover.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <Popover.Trigger className={className} aria-pressed={isActive}>
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align={align} sideOffset={4} collisionPadding={8}>
          <Popover.Popup className={styles.popup}>
            <Popover.Title className={styles.title}>{title}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
