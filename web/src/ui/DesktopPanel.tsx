import { Collapsible } from '@base-ui/react/collapsible';
import { type ReactNode, useState } from 'react';
import { COLOR, LIGHT } from '../adjustments.ts';
import { CurvePanel } from './CurvePanel.tsx';
import { HistogramChart } from './HistogramChart.tsx';
import { Slider } from './Slider.tsx';
import styles from './DesktopPanel.module.css';

export function DesktopPanel() {
  return (
    <aside className={styles.panel} aria-label="調整">
      <HistogramChart />
      <Group title="亮度">
        {LIGHT.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="顏色">
        {COLOR.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="曲線">
        <CurvePanel />
      </Group>
    </aside>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Collapsible.Root
      render={<section aria-label={title} />}
      className={styles.group}
      open={open}
      onOpenChange={(next) => setOpen(next)}
    >
      <h2 className={styles.heading}>
        <Collapsible.Trigger className={styles.trigger}>
          {title} <span>{open ? '收合' : '展開'}</span>
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel>{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}
