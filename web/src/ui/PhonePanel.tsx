import { Tabs } from '@base-ui/react/tabs';
import { Aperture, CircleDashed, Crop, Droplet, Focus, Spline, Sun } from 'lucide-react';
import { useState } from 'react';
import { COLOR, DETAIL, EFFECTS, LIGHT } from '../adjustments.ts';
import { editor, useEditor, usePhotoKind } from '../app.ts';
import { selectAmount, useMixEditing } from '../color-mix-editing.ts';
import { changedColors, MIX_AMOUNTS, mixAdjustment } from '../color-mix.ts';
import { useDetailOpen } from '../zoom.ts';
import { ColorDots } from './ColorMix.tsx';
import { PhoneCropPanel } from './CropPanel.tsx';
import { CurvePanel } from './CurvePanel.tsx';
import { Item, ItemButton, OneAtATime } from './Items.tsx';
import { PhoneMaskPanel, useIsInMask } from './MaskPanel.tsx';
import { PullButton } from './PullButton.tsx';
import { Ruler } from './Ruler.tsx';
import { TabList } from './TabList.tsx';
import items from './Items.module.css';
import styles from './PhonePanel.module.css';

const TABS = [
  { id: 'light', label: '亮度', Icon: Sun },
  { id: 'color', label: '顏色', Icon: Droplet },
  { id: 'effects', label: '效果', Icon: Aperture },
  { id: 'detail', label: '細節', Icon: Focus },
  { id: 'curve', label: '曲線', Icon: Spline },
  { id: 'mask', label: '遮罩', Icon: CircleDashed },
  { id: 'crop', label: '裁切', Icon: Crop },
];

export function PhonePanel() {
  const [tab, setTab] = useState('light');
  // Not a tab of its own state, so that it stays open in another layout.
  const cropping = useEditor((state) => state.cropping);
  const masking = useEditor((state) => state.masking);
  const isInMask = useIsInMask();
  const usesTool = cropping || masking;
  useDetailOpen(tab === 'detail' && !usesTool);
  const open = (next: string) => {
    if (next !== 'crop' && next !== 'mask') setTab(next);
    editor.setCropping(next === 'crop');
    editor.setMasking(next === 'mask');
  };
  const tool = cropping ? 'crop' : 'mask';
  return (
    <Tabs.Root
      className={styles.panel}
      value={usesTool ? tool : tab}
      onValueChange={open}
      aria-label="調整"
    >
      <Tabs.Panel value="light" keepMounted>
        <OneAtATime adjustments={LIGHT} />
      </Tabs.Panel>
      <Tabs.Panel value="color" keepMounted>
        <ColorPanel isOpen={tab === 'color' && !usesTool} />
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
      <Tabs.Panel value="mask">
        <PhoneMaskPanel />
      </Tabs.Panel>
      <Tabs.Panel value="crop">
        <PhoneCropPanel />
      </Tabs.Panel>
      {/* A mask has tabs of its own. */}
      {!isInMask && <TabList tabs={TABS} />}
    </Tabs.Root>
  );
}

/** Like the other colors, and one more item that has a row of colors below it. */
function ColorPanel({ isOpen }: { isOpen: boolean }) {
  const adjustments = COLOR[usePhotoKind()];
  // Null is the mix. An id, because every kind of photo has its own sliders.
  const [pickedId, setPicked] = useState<string | null>('temperature');
  const picked = adjustments.find(({ id }) => id === pickedId);
  const color = useMixEditing((state) => state.color);
  const amount = useMixEditing((state) => state.amount);
  const changed = useEditor((state) => changedColors(state.params.colorMix).length);
  const mixed = mixAdjustment(color, amount);
  return (
    <div className={picked ? items.content : styles.mixing}>
      <div className={items.items} role="group" aria-label="調整項目">
        {adjustments.map((adjustment) => (
          <Item
            key={adjustment.id}
            adjustment={adjustment}
            isPicked={adjustment === picked}
            onPick={() => setPicked(adjustment.id)}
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
            <div className={items.items} role="group" aria-label="混色項目">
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
