import {
  ChevronLeft,
  ChevronRight,
  Flag as FlagIcon,
  FlagOff,
  Image as ImageIcon,
  ImageOff,
  Minus,
} from 'lucide-react';
import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import type { Flag, ListedPhoto } from '../../../../shared/library.ts';
import { FLAG_NAMES } from '../../library/marking.ts';
import type { Opened } from '../../library/preview-loader.ts';
import { Stage } from '../../library/stage.ts';
import { FLAGS } from '../../library/swipe.ts';
import { ICON } from '../icon.ts';
import styles from './one-photo.module.css';

/** What is known about a photo, from the list or from its details. */
export type StagePhoto = Pick<ListedPhoto, 'id' | 'ratio' | 'color' | 'displayable' | 'name'> & {
  /** Its address. */
  thumbnail: string | null;
  label: string;
};

interface Props {
  photo: StagePhoto | null;
  previous: StagePhoto | null;
  next: StagePhoto | null;
  opened: ReadonlyMap<string, Opened>;
  /** Of the photo in the middle, when it is not the one in `opened`. */
  image: HTMLImageElement | null;
  onSwitch: (direction: -1 | 1) => void;
  /** Of the photo in the middle. Null while nobody knows it. */
  flag: Flag | null;
  onFlag: (flag: Flag) => void;
  /** The address of a thumbnail that cannot be loaded. */
  onBroken: (thumbnail: string) => void;
}

/** The photo in the middle, and the ones next to it outside of the screen. */
export function PhotoStage(props: Props) {
  const { photo, previous, next, opened, image, flag, onSwitch, onFlag, onBroken } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);

  const [choice, setChoice] = useState<Flag | null>(null);
  // The stage asks for them in the middle of a gesture.
  const latest = useRef({ flag, onFlag });
  useLayoutEffect(() => {
    latest.current = { flag, onFlag };
  });

  useLayoutEffect(() => {
    if (!stageRef.current || !trackRef.current) return;
    stage.current = new Stage(stageRef.current, trackRef.current, {
      onSwitch,
      flagOf: () => latest.current.flag,
      onChoose: setChoice,
      onFlag: (flag) => latest.current.onFlag(flag),
    });
    return () => stage.current?.destroy();
  }, [onSwitch]);
  const [id, hasPrevious, hasNext] = [photo?.id, previous !== null, next !== null];
  // Another file of the same photo may have another shape.
  const ratio = photo?.ratio;
  useLayoutEffect(() => {
    if (id) stage.current?.update({ id, hasPrevious, hasNext });
  }, [id, hasPrevious, hasNext, ratio]);

  const slides = [
    { photo: previous, position: -1 },
    { photo, position: 0 },
    { photo: next, position: 1 },
  ];
  return (
    <div className={styles.view}>
      <div ref={stageRef} className={styles.stage}>
        <div ref={trackRef} className={styles.track}>
          {slides.map(
            ({ photo, position }) =>
              photo && (
                <Slide
                  key={photo.id}
                  photo={photo}
                  position={position}
                  image={(position === 0 && image) || (opened.get(photo.id)?.image ?? null)}
                  onBroken={onBroken}
                />
              ),
          )}
        </div>
      </div>
      {choice !== null && <FlagChoice now={flag} choice={choice} />}
      <SwitchButton direction={-1} isLast={!hasPrevious} onSwitch={onSwitch} />
      <SwitchButton direction={1} isLast={!hasNext} onSwitch={onSwitch} />
    </div>
  );
}

const FLAG_ICONS = { 1: FlagIcon, 0: Minus, [-1]: FlagOff };

/** Under a finger that goes up or down. The buttons do the same without it. */
function FlagChoice({ now, choice }: { now: Flag | null; choice: Flag }) {
  return (
    <div className={styles.choice} aria-hidden="true">
      {FLAGS.map((flag) => {
        const Icon = FLAG_ICONS[flag];
        return (
          <div key={flag} data-chosen={flag === choice || undefined}>
            <Icon {...ICON} fill={flag === 1 ? 'currentColor' : 'none'} />
            {FLAG_NAMES[flag]}
            {flag === now && <small>現在</small>}
          </div>
        );
      })}
    </div>
  );
}

export function SwitchButton(props: {
  direction: -1 | 1;
  isLast: boolean;
  onSwitch: Props['onSwitch'];
}) {
  const { direction, isLast, onSwitch } = props;
  const name = direction < 0 ? '上一張' : '下一張';
  const Icon = direction < 0 ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      className={direction < 0 ? styles.previous : styles.next}
      aria-label={name}
      title={name}
      // `disabled` would take the focus away at the last photo.
      aria-disabled={isLast}
      onClick={() => onSwitch(direction)}
    >
      <Icon {...ICON} />
    </button>
  );
}

/** More than this is not from rounding. Then the image keeps its own shape inside of the box. */
const MAX_ROUNDING = 0.03;

interface SlideProps {
  photo: StagePhoto;
  position: number;
  image: HTMLImageElement | null;
  onBroken: Props['onBroken'];
}

/** Thumbnail and preview fill the same box, so nothing moves when one replaces the other. */
export function Slide({ photo, position, image, onBroken }: SlideProps) {
  const { thumbnail, color, displayable, name, label } = photo;
  const [seenRatio, setSeenRatio] = useState<number | null>(null);
  // The images themselves are rounded to whole pixels. They only count when
  // nobody has said anything better.
  const ratio = photo.ratio ?? seenRatio ?? (image && image.naturalWidth / image.naturalHeight);
  const fitOf = (seen: number | null) =>
    seen && ratio && Math.abs(seen / ratio - 1) > MAX_ROUNDING ? 'contain' : undefined;
  const hasPicture = displayable && (image !== null || thumbnail !== null);
  const isCurrent = position === 0;
  const box = {
    '--ratio': ratio ?? 1,
    backgroundColor: color === null ? undefined : `#${color.toString(16).padStart(6, '0')}`,
    // Without a ratio, the thumbnail has to say it first.
    visibility: ratio ? undefined : 'hidden',
  } as CSSProperties;
  return (
    <div
      className={styles.slide}
      style={{ '--position': position } as CSSProperties}
      data-current={isCurrent || undefined}
      aria-hidden={!isCurrent}
    >
      {hasPicture ? (
        <div className={styles.box} style={box} data-box="" role="img" aria-label={label}>
          {thumbnail && (
            <img
              src={thumbnail}
              alt=""
              draggable={false}
              decoding="sync"
              data-fit={fitOf(seenRatio)}
              onError={() => onBroken(thumbnail)}
              onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
                setSeenRatio(naturalWidth / naturalHeight)
              }
            />
          )}
          {image && <Preview image={image} fit={fitOf(image.naturalWidth / image.naturalHeight)} />}
        </div>
      ) : (
        <div className={styles.file}>
          {displayable ? <ImageIcon {...ICON} /> : <ImageOff {...ICON} />}
          <strong>{name}</strong>
          {!displayable && <p>不能顯示這種檔案，但可以備份和下載原檔。</p>}
        </div>
      )}
    </div>
  );
}

/** The very element that has been decoded. A new one could be empty for a moment. */
function Preview({ image, fit }: { image: HTMLImageElement; fit: string | undefined }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => place.current?.replaceChildren(image), [image]);
  return <span ref={place} data-preview="" data-fit={fit} />;
}
