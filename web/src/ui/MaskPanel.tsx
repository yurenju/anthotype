import { Tabs } from '@base-ui/react/tabs';
import {
  Aperture,
  ChevronLeft,
  CircleDashed,
  Droplet,
  Eye,
  EyeOff,
  Highlighter,
  PanelTopDashed,
  Plus,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useCanEdit, useEditor } from '../app.ts';
import {
  addLinear,
  deleteMask,
  isMasking,
  selectMask,
  setTuning,
  toggleMask,
  toggleShowing,
  useMaskEditing,
} from '../mask-editing.ts';
import { findMask, maskAdjustments, maskName } from '../masks.ts';
import type { Mask } from '../params.ts';
import { Group } from './Group.tsx';
import { ICON } from './icon.ts';
import { OneAtATime } from './Items.tsx';
import { MaskThumbnail } from './MaskThumbnail.tsx';
import { Slider } from './Slider.tsx';
import { TabList } from './TabList.tsx';
import styles from './MaskPanel.module.css';

const EMPTY = '只調整照片的一部分，例如壓暗天空。';

function useSelectedMask(): Mask | undefined {
  const id = useMaskEditing((state) => state.selected);
  return useEditor((state) => findMask(state.params, id));
}

/** Whether a phone shows one mask instead of the list. */
export function useIsInMask(): boolean {
  const mask = useSelectedMask();
  return useEditor(isMasking) && mask !== undefined;
}

/** They stay the same while the mask changes, which keeps what is picked. */
function useAdjustments(mask: Mask) {
  const { id, number } = mask;
  return useMemo(
    () => ({
      light: maskAdjustments({ id, number }, 'light'),
      color: maskAdjustments({ id, number }, 'color'),
      effects: maskAdjustments({ id, number }, 'effects'),
    }),
    [id, number],
  );
}

/** In the panel of a wide screen. */
export function DesktopMaskPanel() {
  const masks = useEditor((state) => state.params.masks);
  const selected = useSelectedMask();
  const disabled = !useCanEdit();
  return (
    <>
      {masks.length === 0 && <p className={styles.hint}>{EMPTY}</p>}
      <button type="button" className={styles.add} disabled={disabled} onClick={addLinear}>
        <PanelTopDashed {...ICON} />
        新增線性
      </button>
      <ul className={styles.list} aria-label="遮罩清單">
        {masks.map((mask) => (
          <Row key={mask.id} mask={mask} isSelected={mask === selected} />
        ))}
      </ul>
      {selected && <SelectedMask key={selected.id} mask={selected} />}
    </>
  );
}

function Row({ mask, isSelected }: { mask: Mask; isSelected: boolean }) {
  const disabled = !useCanEdit();
  const name = maskName(mask);
  const label = mask.enabled ? '關掉' : '打開';
  const Icon = mask.enabled ? Eye : EyeOff;
  return (
    <li className={styles.row}>
      <button
        type="button"
        className={mask.enabled ? '' : styles.off}
        aria-pressed={isSelected}
        disabled={disabled}
        onClick={() => selectMask(mask.id)}
      >
        <MaskThumbnail mask={mask} size={34} />
        {name}
      </button>
      <button
        type="button"
        aria-label={`${label}${name}`}
        title={label}
        disabled={disabled}
        onClick={() => toggleMask(mask.id)}
      >
        <Icon {...ICON} />
      </button>
    </li>
  );
}

function SelectedMask({ mask }: { mask: Mask }) {
  const { light, color, effects } = useAdjustments(mask);
  return (
    <>
      <div className={styles.tools}>
        <ShowButton className={styles.tool} />
        <DeleteButton mask={mask} />
      </div>
      <Tuning>
        <Group title="亮度">
          {light.map((adjustment) => (
            <Slider key={adjustment.id} adjustment={adjustment} />
          ))}
        </Group>
        <Group title="顏色">
          {color.map((adjustment) => (
            <Slider key={adjustment.id} adjustment={adjustment} />
          ))}
        </Group>
        <Group title="效果">
          {effects.map((adjustment) => (
            <Slider key={adjustment.id} adjustment={adjustment} />
          ))}
        </Group>
      </Tuning>
    </>
  );
}

const TABS = [
  { id: 'range', label: '範圍', Icon: CircleDashed },
  { id: 'light', label: '亮度', Icon: Sun },
  { id: 'color', label: '顏色', Icon: Droplet },
  { id: 'effects', label: '效果', Icon: Aperture },
];

/** Keeps the focus here when the button that was pressed is gone. */
function useFocusWhenLost(): RefObject<HTMLButtonElement | null> {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
  }, []);
  return button;
}

/** On a phone: a list first, and then one mask with its own tabs. */
export function PhoneMaskPanel() {
  const mask = useSelectedMask();
  return mask ? <OneMask key={mask.id} mask={mask} /> : <Cards />;
}

function Cards() {
  const add = useFocusWhenLost();
  const masks = useEditor((state) => state.params.masks);
  const disabled = !useCanEdit();
  if (masks.length === 0) {
    return (
      <div className={styles.empty}>
        <p>{EMPTY}</p>
        <button
          ref={add}
          type="button"
          className={styles.add}
          disabled={disabled}
          onClick={addLinear}
        >
          <PanelTopDashed {...ICON} />
          新增線性
        </button>
      </div>
    );
  }
  return (
    <>
      <div className={styles.head}>
        <h2>遮罩</h2>
        <small>點一個來修改</small>
      </div>
      <ul className={styles.cards} aria-label="遮罩清單">
        <li>
          <button ref={add} type="button" disabled={disabled} onClick={addLinear}>
            <Plus {...ICON} />
            新增
          </button>
        </li>
        {masks.map((mask) => (
          <li key={mask.id}>
            <button
              type="button"
              className={mask.enabled ? '' : styles.off}
              disabled={disabled}
              onClick={() => selectMask(mask.id)}
            >
              <MaskThumbnail mask={mask} size={52} />
              {maskName(mask)}
              {!mask.enabled && <small>已關掉</small>}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function OneMask({ mask }: { mask: Mask }) {
  const { light, color, effects } = useAdjustments(mask);
  const back = useFocusWhenLost();
  const disabled = !useCanEdit();
  const Icon = mask.enabled ? Eye : EyeOff;
  return (
    <Tabs.Root defaultValue="range" aria-label={maskName(mask)} className={styles.mask}>
      <div className={styles.head}>
        <button ref={back} type="button" aria-label="回到遮罩清單" onClick={() => selectMask(null)}>
          <ChevronLeft {...ICON} />
          遮罩
        </button>
        <MaskThumbnail mask={mask} size={34} />
        <h2>{maskName(mask)}</h2>
        <ShowButton className={styles.show} />
      </div>
      <Tabs.Panel value="range" className={styles.range}>
        <div className={styles.tools}>
          <button
            type="button"
            className={styles.tool}
            disabled={disabled}
            onClick={() => toggleMask(mask.id)}
          >
            <Icon {...ICON} />
            {mask.enabled ? '關掉' : '打開'}
          </button>
          <DeleteButton mask={mask} />
        </div>
        <p>拖照片上的白點，改位置、方向和漸變的寬度</p>
      </Tabs.Panel>
      <Tuning>
        <Tabs.Panel value="light" keepMounted>
          <OneAtATime adjustments={light} />
        </Tabs.Panel>
        <Tabs.Panel value="color" keepMounted>
          <OneAtATime adjustments={color} />
        </Tabs.Panel>
        <Tabs.Panel value="effects" keepMounted>
          <OneAtATime adjustments={effects} />
        </Tabs.Panel>
      </Tuning>
      <TabList tabs={TABS} />
    </Tabs.Root>
  );
}

/** Makes the photo red where the mask applies. */
function ShowButton({ className }: { className: string | undefined }) {
  const disabled = !useCanEdit();
  const showing = useMaskEditing((state) => state.showing);
  return (
    <button
      type="button"
      className={className}
      title="用紅色蓋住遮罩套用的地方"
      aria-pressed={showing}
      disabled={disabled}
      onClick={toggleShowing}
    >
      <Highlighter {...ICON} />
      看範圍
    </button>
  );
}

function DeleteButton({ mask }: { mask: Mask }) {
  const disabled = !useCanEdit();
  return (
    <button
      type="button"
      className={styles.tool}
      disabled={disabled}
      onClick={() => deleteMask(mask.id)}
    >
      <Trash2 {...ICON} />
      刪除
    </button>
  );
}

/** Nothing covers the photo while a slider in it is held. */
function Tuning({ children }: { children: ReactNode }) {
  const stop = () => setTuning(false);
  // Such as undo of the mask itself, with a slider still held.
  useEffect(() => stop, []);
  const start = (event: PointerEvent) => {
    if (event.button === 0 && (event.target as Element).closest('[role=slider]')) setTuning(true);
  };
  return (
    <div
      onPointerDown={start}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      {children}
    </div>
  );
}
