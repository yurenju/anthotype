import { Tabs } from '@base-ui/react/tabs';
import type { LucideIcon } from 'lucide-react';
import { ICON } from './icon.ts';
import styles from './TabList.module.css';

/** At the bottom of a phone. Goes into a `Tabs.Root`. */
export function TabList({ tabs }: { tabs: { id: string; label: string; Icon: LucideIcon }[] }) {
  return (
    <Tabs.List className={styles.tabs}>
      {tabs.map(({ id, label, Icon }) => (
        <Tabs.Tab key={id} value={id} className={styles.tab}>
          <Icon {...ICON} />
          {label}
        </Tabs.Tab>
      ))}
    </Tabs.List>
  );
}
