import { Popover } from '@base-ui/react/popover';
import type { ReactNode, Ref } from 'react';
import styles from './popup.module.css';

interface Props {
  /** What the button shows. */
  trigger: ReactNode;
  className: string | undefined;
  title: string;
  align: 'start' | 'center' | 'end';
  /** Of the button. */
  side?: 'top' | 'bottom';
  /** What is behind the button has an effect now. */
  isActive?: boolean;
  /** The button, for what has to go back to it after the list is gone. */
  button?: Ref<HTMLButtonElement>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

/** A button in a bar with a list next to it. */
export function Popup(props: Props) {
  const {
    trigger,
    className,
    title,
    align,
    side = 'bottom',
    isActive,
    button,
    open,
    onOpenChange,
    children,
  } = props;
  return (
    <Popover.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <Popover.Trigger ref={button} className={className} aria-pressed={isActive}>
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side={side} align={align} sideOffset={4} collisionPadding={8}>
          <Popover.Popup className={styles.popup}>
            <Popover.Title className={styles.title}>{title}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
