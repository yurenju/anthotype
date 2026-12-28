import { Tabs } from '@base-ui/react/tabs';
import { Aperture, Crop, Droplet, Focus, Spline, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type Adjustment, COLOR, DETAIL, EFFECTS, LIGHT } from '../adjustments.ts';
import { asShotLight, editor, useCanEdit, useEditor } from '../app.ts';
import { selectAmount, useMixEditing } from '../color-mix-editing.ts';
import { changedColors, MIX_AMOUNTS, mixAdjustment } from '../color-mix.ts';
import { useDetailOpen } from '../zoom.ts';
import { ColorDots } from './ColorMix.tsx';
import { PhoneCropPanel } from './CropPanel.tsx';
import { CurvePanel } from './CurvePanel.tsx';
import { ICON } from './icon.ts';
import { PullButton } from './PullButton.tsx';
import { Ruler } from './Ruler.tsx';
import styles from './PhonePanel.module.css';

const TABS = [
  { id: 'light', label: '亮度', Icon: Sun },
  { id: 'color', label: '顏色', Icon: Droplet },
  { id: 'effects', label: '效果', Icon: Aperture },
  { id: 'detail', label: '細節', Icon: Focus },
  { id: 'curve', label: '曲線', Icon: Spline },
  { id: 'crop', label: '裁切', Icon: Crop },
];

export function PhonePanel() {
  const [tab, setTab] = useState('light');
  // Not a tab of its own state, so that it stays open in another layout.
  const cropping = useEditor((state) => state.cropping);
  useDetailOpen(tab === 'detail' && !cropping);
  const open = (next: string) => {
    if (next !== 'crop') setTab(next);
    editor.setCropping(next === 'crop');
  };
  return (
    <Tabs.Root
      className={styles.panel}
      value={cropping ? 'crop' : tab}
      onValueChange={open}
      aria-label="調整"
    >
      <Tabs.Panel value="light" keepMounted>
        <OneAtATime adjustments={LIGHT} />
      </Tabs.Panel>
      <Tabs.Panel value="color" keepMounted>
        <ColorPanel isOpen={tab === 'color' && !cropping} />
      </Tabs.Panel>
      <Tabs.Panel value="effects" keepMounted>
        <OneAtATime adjustments={EFFECTS} />
      </Tabs.Panel>
      <Tabs.Panel value="detail" keepMounted>
        <OneAtATime adjustments={DETAIL} />
      </Tabs.Panel>
      {/* Not kept, because dragging on the photo depends on it being open. */}
      <Tabs.Panel value="curve">
        <CurvePanel />
      </Tabs.Panel>
      <Tabs.Panel value="crop">
        <PhoneCropPanel />
      </Tabs.Panel>
      <Tabs.List className={styles.tabs}>
        {TABS.map(({ id, label, Icon }) => (
          <Tabs.Tab key={id} value={id} className={styles.tab}>
            <Icon {...ICON} />
            {label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}

/** A row to pick an adjustment from, and a ruler for the picked one. */
function OneAtATime({ adjustments }: { adjustments: Adjustment[] }) {
  const [picked, setPicked] = useState(adjustments[0]);
  return (
    <div className={styles.content}>
      <div className={styles.items} role="group" aria-label="調整項目">
        {adjustments.map((adjustment) => (
          <Item
            key={adjustment.id}
            adjustment={adjustment}
            isPicked={adjustment === picked}
            onPick={() => setPicked(adjustment)}
          />
        ))}
      </div>
      {/* The key drops what is left of a drag on the last one. */}
      {picked && <Ruler key={picked.id} adjustment={picked} />}
    </div>
  );
}

/** Like the other colors, and one more item that has a row of colors below it. */
function ColorPanel({ isOpen }: { isOpen: boolean }) {
  // Null is the mix.
  const [picked, setPicked] = useState<Adjustment | null>(COLOR[0] ?? null);
  const color = useMixEditing((state) => state.color);
  const amount = useMixEditing((state) => state.amount);
  const changed = useEditor((state) => changedColors(state.params.colorMix).length);
  const mixed = mixAdjustment(color, amount);
  return (
    <div className={`${styles.content} ${picked ? '' : styles.mixing}`}>
      <div className={styles.items} role="group" aria-label="調整項目">
        {COLOR.map((adjustment) => (
          <Item
            key={adjustment.id}
            adjustment={adjustment}
            isPicked={adjustment === picked}
            onPick={() => setPicked(adjustment)}
          />
        ))}
        <ItemButton
          label="混色"
          value={changed ? `${changed} 色` : '0'}
          isChanged={changed > 0}
          isPicked={!picked}
          onPick={() => setPicked(null)}
        />
      </div>
      {!picked && (
        <>
          <ColorDots />
          <div className={styles.amounts}>
            <div className={styles.items} role="group" aria-label="混色項目">
              {MIX_AMOUNTS.map(({ id }) => (
                <Item
                  key={id}
                  adjustment={mixAdjustment(color, id)}
                  isPicked={id === amount}
                  onPick={() => selectAmount(id)}
                />
              ))}
            </div>
            {/* Not kept, because dragging on the photo depends on it being there. */}
            {isOpen && <PullButton target="mix" />}
          </div>
        </>
      )}
      <Ruler key={(picked ?? mixed).id} adjustment={picked ?? mixed} />
    </div>
  );
}

function Item(props: { adjustment: Adjustment; isPicked: boolean; onPick: () => void }) {
  const { adjustment, isPicked, onPick } = props;
  const value = useEditor((state) => adjustment.get(state.params, asShotLight(state)));
  const initial = useEditor((state) => adjustment.initial(asShotLight(state)));
  return (
    <ItemButton
      label={adjustment.label}
      value={adjustment.format(value)}
      isChanged={value !== initial}
      isPicked={isPicked}
      onPick={onPick}
    />
  );
}

function ItemButton(props: {
  label: string;
  value: string;
  isChanged: boolean;
  isPicked: boolean;
  onPick: () => void;
}) {
  const { label, value, isChanged, isPicked, onPick } = props;
  const button = useRef<HTMLButtonElement>(null);
  const disabled = !useCanEdit();
  useEffect(() => {
    if (isPicked) button.current?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [isPicked]);
  return (
    <button
      ref={button}
      type="button"
      className={`${styles.item} ${isChanged ? styles.changed : ''}`}
      aria-pressed={isPicked}
      disabled={disabled}
      onClick={onPick}
    >
      {label}
      <small>{value}</small>
    </button>
  );
}
