import { CircleDashed, Crop, SlidersVertical } from 'lucide-react';
import { useEffect, useState } from 'react';
import { COLOR, DETAIL, EFFECTS, LIGHT } from '../adjustments.ts';
import { editor, exporter, useEditor, usePhotoKind } from '../app.ts';
import { useDetailOpen } from '../zoom.ts';
import { ColorMixPanel } from './ColorMix.tsx';
import { DesktopCropPanel } from './CropPanel.tsx';
import { CurvePanel } from './CurvePanel.tsx';
import { Group } from './Group.tsx';
import { HistogramChart } from './HistogramChart.tsx';
import { ICON } from './icon.ts';
import { DesktopMaskPanel } from './MaskPanel.tsx';
import { Slider } from './Slider.tsx';
import styles from './DesktopPanel.module.css';

type Mode = 'adjust' | 'mask' | 'crop';

function open(mode: Mode): void {
  editor.setCropping(mode === 'crop');
  editor.setMasking(mode === 'mask');
}

export function DesktopPanel() {
  const cropping = useEditor((state) => state.cropping);
  const masking = useEditor((state) => state.masking);
  const isOpen = !cropping && !masking;
  return (
    <aside className={styles.panel} aria-label="調整">
      <ModeSwitch mode={cropping ? 'crop' : masking ? 'mask' : 'adjust'} />
      <HistogramChart />
      {cropping && <DesktopCropPanel />}
      {masking && <DesktopMaskPanel />}
      {/* Only hidden, so that closed groups stay closed. */}
      <div hidden={!isOpen}>
        <Adjustments isOpen={isOpen} />
      </div>
    </aside>
  );
}

const MODES = [
  { id: 'adjust', label: '調整', key: null, Icon: SlidersVertical },
  { id: 'mask', label: '遮罩', key: 'm', Icon: CircleDashed },
  { id: 'crop', label: '裁切', key: 'r', Icon: Crop },
] as const;

function ModeSwitch({ mode }: { mode: Mode }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const pressed = MODES.find(({ key }) => key === event.key.toLowerCase());
      if (!pressed || event.repeat || exporter.isOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as Element).closest('input, textarea')) return;
      open(pressed.id === mode ? 'adjust' : pressed.id);
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [mode]);
  return (
    <div className={styles.modes} role="group" aria-label="面板">
      {MODES.map(({ id, label, key, Icon }) => (
        <button
          key={id}
          type="button"
          title={key ? `${label}（${key.toUpperCase()}）` : undefined}
          aria-pressed={id === mode}
          onClick={() => open(id)}
        >
          <Icon {...ICON} />
          {label}
        </button>
      ))}
    </div>
  );
}

function Adjustments({ isOpen }: { isOpen: boolean }) {
  const kind = usePhotoKind();
  const [isDetailOpen, setDetailOpen] = useState(true);
  useDetailOpen(isDetailOpen && isOpen);
  return (
    <>
      <Group title="亮度">
        {LIGHT.map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
      </Group>
      <Group title="顏色">
        {COLOR[kind].map((adjustment) => (
          <Slider key={adjustment.id} adjustment={adjustment} />
        ))}
        {/* Not kept either, like the curve. */}
        {isOpen && <ColorMixPanel />}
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
        {isOpen && <CurvePanel />}
      </Group>
    </>
  );
}
