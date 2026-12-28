import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ICON } from './icon.ts';
import styles from './Group.module.css';

interface GroupProps {
  title: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/** A part of the desktop panel that can be closed. */
export function Group({ title, onOpenChange, children }: GroupProps) {
  const [open, setOpen] = useState(true);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <Collapsible.Root
      render={<section aria-label={title} />}
      className={styles.group}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <h2 className={styles.heading}>
        <Collapsible.Trigger className={styles.trigger} title={open ? '收合' : '展開'}>
          {title} <Chevron {...ICON} />
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel>{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}
