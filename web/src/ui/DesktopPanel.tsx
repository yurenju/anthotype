import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronDown, ChevronUp, Crop, SlidersVertical } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { COLOR, DETAIL, EFFECTS, LIGHT } from '../adjustments.ts';
import { editor, exporter, useEditor } from '../app.ts';
import { useDetailOpen } from '../zoom.ts';
import { ColorMixPanel } from './ColorMix.tsx';
import { DesktopCropPanel } from './CropPanel.tsx';
import { CurvePanel } from './CurvePanel.tsx';
import { HistogramChart } from './HistogramChart.tsx';
import { ICON } from './icon.ts';
import { Slider } from './Slider.tsx';
import styles from './DesktopPanel.module.css';

export function DesktopPanel() {
  const cropping = useEditor((state) => state.cropping);
  return (
    <aside className={styles.panel} aria-label="調整">
      <ModeSwitch cropping={cropping} />
      <HistogramChart />
      {cropping && <DesktopCropPanel />}
      {/* Only hidden, so that closed groups stay closed. */}
      <div hidden={cropping}>
        <Adjustments cropping={cropping} />
      </div>
    </aside>
  );
}

function ModeSwitch({ cropping }: { cropping: boolean }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'r' || event.repeat) return;
      if (exporter.isOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as Element).closest('input, textarea')) return;
      editor.setCropping(!editor.state.cropping);
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);
  return (
    <div className={styles.modes} role="group" aria-label="面板">
      <button type="button" aria-pressed={!cropping} onClick={() => editor.setCropping(false)}>
        <SlidersVertical {...ICON} />
        調整
      </button>
      <button
        type="button"
        title="裁切（R）"
        aria-pressed={cropping}
        onClick={() => editor.setCropping(true)}
      >
        <Crop {...ICON} />
        裁切
      </button>
    </div>
  );
}

function Adjustments({ cropping }: { cropping: boolean }) {
  const [isDetailOpen, setDetailOpen] = useState(true);
  useDetailOpen(isDetailOpen && !cropping);
  return (
    <>
      <Group title="亮度">
        {LIGHT.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="顏色">
        {COLOR.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
        {/* Not kept either, like the curve. */}
        {!cropping && <ColorMixPanel />}
      </Group>
      <Group title="效果">
        {EFFECTS.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="細節" onOpenChange={setDetailOpen}>
        {DETAIL.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="曲線">
        {/* Not kept, because dragging on the photo depends on it being open. */}
        {!cropping && <CurvePanel />}
      </Group>
    </>
  );
}

interface GroupProps {
  title: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

function Group({ title, onOpenChange, children }: GroupProps) {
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
