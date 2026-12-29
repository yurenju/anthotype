import { Image, ImageOff, Images } from 'lucide-react';
import { useState } from 'react';
import type { ListedPhoto } from '../../../../shared/library.ts';
import { library, useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import styles from './albums.module.css';

interface Props {
  photo: ListedPhoto | null;
  /** The thumbnail is there, or is not going to come. */
  onSettled?: () => void;
}

/** A square from the photo that stands for an album. The name is next to it. */
export function Cover({ photo, onSettled }: Props) {
  // Both may have a thumbnail that the list does not know.
  useLibrary((state) => state.local);
  useLibrary((state) => state.looks);
  const error = useLibrary((state) => state.error);
  const address = photo && library.thumbnailOf(photo);
  const [broken, setBroken] = useState<string | null>(null);
  const [lastError, setLastError] = useState(error);
  if (error !== lastError) {
    setLastError(error);
    // Someone has logged in again, or the network is back.
    if (!error) setBroken(null);
  }
  const Icon = !photo ? Images : photo.displayable ? Image : ImageOff;
  const color = photo?.color;
  return (
    <span
      className={styles.cover}
      style={
        typeof color === 'number'
          ? { background: `#${color.toString(16).padStart(6, '0')}` }
          : undefined
      }
    >
      {address && address !== broken ? (
        <img
          key={address}
          src={address}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={onSettled}
          onError={() => {
            setBroken(address);
            onSettled?.();
            // It finds out whether the login has ended or the network is gone.
            void library.refresh();
          }}
        />
      ) : (
        <Icon {...ICON} />
      )}
    </span>
  );
}
