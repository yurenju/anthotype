import { Tabs } from '@base-ui/react/tabs';
import {
  Aperture,
  ChevronLeft,
  CircleDashed,
  CircleDot,
  CircleMinus,
  CirclePlus,
  Contrast,
  Copy,
  Diff,
  Droplet,
  Eye,
  EyeOff,
  Highlighter,
  type LucideIcon,
  PanelTopDashed,
  Plus,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useCanEdit, useEditor } from '../app.ts';
import {
  addPart,
  addShape,
  deleteShape,
  duplicateMask,
  hasRoom,
  invertShape,
  isMasking,
  NEW_PART,
  partOf,
  selectMask,
  setTuning,
  toggleMask,
  toggleShowing,
  useMaskEditing,
} from '../mask-editing.ts';
import {
  findMask,
  KINDS,
  maskAdjustments,
  maskName,
  OPS,
  partName,
  shapeName,
  softnessAdjustment,
} from '../masks.ts';
import type { Mask, MaskShape } from '../params.ts';
import { Group } from './Group.tsx';
import { ICON } from './icon.ts';
import { OneAtATime } from './Items.tsx';
import { MaskThumbnail } from './MaskThumbnail.tsx';
import { Ruler } from './Ruler.tsx';
import { Slider } from './Slider.tsx';
import { TabList } from './TabList.tsx';
import styles from './MaskPanel.module.css';

const EMPTY = '只調整照片的一部分。線性適合天空和地面，圓形適合人或主體。';
const KIND_ICONS = { linear: PanelTopDashed, radial: CircleDot };
const ALL_KINDS: MaskShape['kind'][] = ['linear', 'radial'];
const OP_ICONS = { add: CirclePlus, subtract: CircleMinus };
const ALL_OPS: MaskShape['op'][] = ['add', 'subtract'];

function useSelectedMask(): Mask | undefined {
  const id = useMaskEditing((state) => state.selected);
  return useEditor((state) => findMask(state.params, id));
}

/** Whether a phone shows one mask instead of the list. */
export function useIsInMask(): boolean {
  const mask = useSelectedMask();
  return useEditor(isMasking) && mask !== undefined;
}

const usePart = (mask: Mask): number => useMaskEditing((editing) => partOf(mask, editing));

/** Short, to fit on a card. */
const offLabel = ({ shapes }: Mask): string =>
  shapes.length > 1 ? `已關掉 ±${shapes.length - 1}` : '已關掉';

/** Says how many shapes a mask has besides its first one. */
const partCount = ({ shapes }: Mask): string | null =>
  shapes.length > 1 ? `加減 ${shapes.length - 1} 塊` : null;

/** Keeps the focus here when the button that was pressed is gone. */
function useFocusWhenLost(isOn = true): RefObject<HTMLButtonElement | null> {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isOn && document.activeElement === document.body)
      button.current?.focus({ preventScroll: true });
  }, [isOn]);
  return button;
}

/** One button for each shape that a mask can have. */
function Kinds({
  verb = '',
  first,
  onPick,
}: {
  verb?: string;
  first?: RefObject<HTMLButtonElement | null> | undefined;
  onPick: (kind: MaskShape['kind']) => void;
}) {
  const disabled = !useCanEdit();
  return (
    <div className={styles.kinds}>
      {ALL_KINDS.map((kind, i) => {
        const Icon = KIND_ICONS[kind];
        return (
          <button
            key={kind}
            ref={i === 0 ? first : undefined}
            type="button"
            className={styles.add}
            disabled={disabled}
            onClick={() => onPick(kind)}
          >
            <Icon {...ICON} />
            {verb}
            {KINDS[kind]}
          </button>
        );
      })}
    </div>
  );
}

/** They stay the same while the mask changes, which keeps what is picked. */
function useAdjustments(mask: Mask) {
  const { id } = mask;
  const name = maskName(mask);
  const part = usePart(mask);
  const softName = shapeName(mask, part);
  const softness = useMemo(() => softnessAdjustment(id, softName, part), [id, softName, part]);
  const adjustments = useMemo(
    () => ({
      light: maskAdjustments(id, name, 'light'),
      color: maskAdjustments(id, name, 'color'),
      effects: maskAdjustments(id, name, 'effects'),
    }),
    [id, name],
  );
  return { ...adjustments, softness };
}

/** In the panel of a wide screen. */
export function DesktopMaskPanel() {
  const masks = useEditor((state) => state.params.masks);
  const selected = useSelectedMask();
  return (
    <>
      {masks.length === 0 && <p className={styles.hint}>{EMPTY}</p>}
      <Kinds verb="新增" onPick={addShape} />
      <ul className={styles.list} aria-label="遮罩清單">
        {masks.map((mask) => (
          <Row key={mask.id} mask={mask} isOpen={mask === selected} />
        ))}
      </ul>
      {selected && <SelectedMask mask={selected} />}
    </>
  );
}

/** One mask of the list. All of its shapes are in one frame, while it is open. */
function Row({ mask, isOpen }: { mask: Mask; isOpen: boolean }) {
  const disabled = !useCanEdit();
  const part = usePart(mask);
  const name = maskName(mask);
  const label = mask.enabled ? '關掉' : '打開';
  const Icon = mask.enabled ? Eye : EyeOff;
  const isGroup = mask.shapes.length > 1;
  return (
    <li className={isGroup && isOpen ? styles.group : ''}>
      <div className={styles.row}>
        <button
          type="button"
          className={mask.enabled ? '' : styles.off}
          aria-pressed={isOpen && part === 0}
          disabled={disabled}
          onClick={() => selectMask(mask.id)}
        >
          <MaskThumbnail mask={mask} size={34} />
          {name}
          {!isOpen && <small>{partCount(mask)}</small>}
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
      </div>
      {isOpen && isGroup && (
        <ul aria-label={`${name}加減的部分`}>
          {mask.shapes.slice(1).map((shape, i) => {
            const Icon = OP_ICONS[shape.op];
            return (
              <li key={i} className={`${styles.row} ${styles.part}`}>
                <button
                  type="button"
                  aria-pressed={part === i + 1}
                  disabled={disabled}
                  onClick={() => selectMask(mask.id, i + 1)}
                >
                  <Icon {...ICON} />
                  {partName(shape)}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function SelectedMask({ mask }: { mask: Mask }) {
  const { light, color, effects, softness } = useAdjustments(mask);
  const part = usePart(mask);
  const shape = mask.shapes[part];
  return (
    <>
      <Tools mask={mask}>
        <ShowButton className={styles.tool} />
      </Tools>
      {shape?.kind === 'radial' && <Slider key={`${mask.id} ${part}`} adjustment={softness} />}
      <Tuning key={mask.id}>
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

/** On a phone: a list first, and then one mask with its own tabs. */
export function PhoneMaskPanel() {
  const mask = useSelectedMask();
  return mask ? <OneMask key={mask.id} mask={mask} /> : <Cards />;
}

function Cards() {
  const [isAdding, setAdding] = useState(false);
  const masks = useEditor((state) => state.params.masks);
  if (masks.length === 0) return <Choice text={EMPTY} />;
  if (isAdding) return <Choice text="要新增哪一種？" onCancel={() => setAdding(false)} />;
  return <List masks={masks} onAdd={() => setAdding(hasRoom())} />;
}

function Choice({ text, onCancel }: { text: string; onCancel?: () => void }) {
  const first = useFocusWhenLost();
  return (
    <div className={styles.empty}>
      <p>{text}</p>
      <Kinds first={first} onPick={addShape} />
      {onCancel && (
        <button type="button" onClick={onCancel}>
          取消
        </button>
      )}
    </div>
  );
}

function List({ masks, onAdd }: { masks: readonly Mask[]; onAdd: () => void }) {
  const add = useFocusWhenLost();
  const disabled = !useCanEdit();
  return (
    <>
      <div className={styles.head}>
        <h2>遮罩</h2>
        <small>點一個來修改</small>
      </div>
      <ul className={styles.cards} aria-label="遮罩清單">
        <li>
          <button ref={add} type="button" disabled={disabled} onClick={onAdd}>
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
              <small>{mask.enabled ? partCount(mask) : offLabel(mask)}</small>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function OneMask({ mask }: { mask: Mask }) {
  const { light, color, effects, softness } = useAdjustments(mask);
  const back = useFocusWhenLost();
  const disabled = !useCanEdit();
  const part = usePart(mask);
  const shape = mask.shapes[part];
  const Icon = mask.enabled ? Eye : EyeOff;
  return (
    <Tabs.Root defaultValue="range" aria-label={maskName(mask)} className={styles.mask}>
      <div className={styles.head}>
        <button ref={back} type="button" aria-label="回到遮罩清單" onClick={() => selectMask(null)}>
          <ChevronLeft {...ICON} />
          遮罩
        </button>
        {mask.shapes.length > 1 ? (
          <Shapes mask={mask} />
        ) : (
          <>
            <MaskThumbnail mask={mask} size={34} />
            <h2>{maskName(mask)}</h2>
          </>
        )}
        <ShowButton className={styles.show} />
      </div>
      <Tabs.Panel value="range" className={styles.range}>
        <Tools
          mask={mask}
          below={
            shape?.kind === 'radial' ? (
              <Ruler key={`${mask.id} ${part}`} adjustment={softness} isAlone />
            ) : (
              <p>拖照片上的白點，改位置、方向和漸變的寬度</p>
            )
          }
        >
          <button
            type="button"
            className={styles.tool}
            disabled={disabled}
            onClick={() => toggleMask(mask.id)}
          >
            <Icon {...ICON} />
            {mask.enabled ? '關掉' : '打開'}
          </button>
        </Tools>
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

/** On a phone, the shapes of a mask in one frame, joined by dots. */
function Shapes({ mask }: { mask: Mask }) {
  const disabled = !useCanEdit();
  const part = usePart(mask);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[part]?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [part]);
  return (
    <div ref={list} className={styles.shapes} role="group" aria-label={`${maskName(mask)}的範圍`}>
      {mask.shapes.map((shape, i) => {
        const Icon = OP_ICONS[shape.op];
        return (
          <button
            key={i}
            type="button"
            aria-label={i > 0 ? partName(shape) : maskName(mask)}
            aria-pressed={i === part}
            disabled={disabled}
            onClick={() => selectMask(mask.id, i)}
          >
            {i > 0 ? <Icon {...ICON} /> : <MaskThumbnail mask={mask} size={34} />}
            {i > 0 ? KINDS[shape.kind] : maskName(mask)}
          </button>
        );
      })}
    </div>
  );
}

/** What can be done with the selected shape. `below` gives way to a choice. */
function Tools({ mask, children, below }: { mask: Mask; children: ReactNode; below?: ReactNode }) {
  // Not yet known before the first choice.
  const [isAdding, setAdding] = useState<boolean>();
  const [chosenFor, setChosenFor] = useState(mask.id);
  if (chosenFor !== mask.id) {
    setChosenFor(mask.id);
    setAdding(undefined);
  }
  const more = useFocusWhenLost(isAdding === false);
  const part = usePart(mask);
  const disabled = !useCanEdit();
  const shape = mask.shapes[part];
  if (isAdding) return <PartChoice mask={mask} onDone={() => setAdding(false)} />;
  return (
    <>
      <div className={styles.tools}>
        {children}
        <Tool
          Icon={Contrast}
          title="改成套用在範圍以外"
          aria-pressed={shape?.invert ?? false}
          disabled={disabled}
          onClick={() => invertShape(mask.id, part)}
        >
          反轉
        </Tool>
        <Tool
          ref={more}
          Icon={Diff}
          title="在同一個遮罩增加或減去一塊"
          disabled={disabled}
          onClick={() => setAdding(hasRoom(NEW_PART))}
        >
          加減
        </Tool>
        <Tool
          Icon={Copy}
          title="複製整個遮罩"
          disabled={disabled}
          onClick={() => duplicateMask(mask.id)}
        >
          複製
        </Tool>
        <Tool
          Icon={Trash2}
          title={part > 0 ? '只刪除這一塊' : '刪除整個遮罩'}
          disabled={disabled}
          onClick={() => deleteShape(mask.id, part)}
        >
          {part > 0 ? '刪這塊' : '刪除'}
        </Tool>
      </div>
      {below}
    </>
  );
}

function Tool({ Icon, children, ...props }: ComponentProps<'button'> & { Icon: LucideIcon }) {
  return (
    <button type="button" className={styles.tool} {...props}>
      <Icon {...ICON} />
      {children}
    </button>
  );
}

/** Which shape to add to a mask, or to take away from it. */
function PartChoice({ mask, onDone }: { mask: Mask; onDone: () => void }) {
  const first = useFocusWhenLost();
  return (
    <div className={styles.choice}>
      {ALL_OPS.map((op, i) => (
        <div key={op} role="group" aria-label={OPS[op]}>
          <span>{OPS[op]}</span>
          <Kinds
            first={i === 0 ? first : undefined}
            onPick={(kind) => {
              addPart(mask.id, op, kind);
              onDone();
            }}
          />
        </div>
      ))}
      <button type="button" onClick={onDone}>
        取消
      </button>
    </div>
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
