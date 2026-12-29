import { Search } from 'lucide-react';
import type { Ref } from 'react';
import { ICON } from '../icon.ts';
import styles from './albums.module.css';

interface Props {
  text: string;
  onText: (text: string) => void;
  field?: Ref<HTMLInputElement>;
}

/** The part of a name that someone looks for. */
export function FindAlbum({ text, onText, field }: Props) {
  return (
    <label className={styles.find}>
      <Search {...ICON} />
      <input
        ref={field}
        type="search"
        aria-label="搜尋相簿"
        placeholder="搜尋相簿"
        value={text}
        autoComplete="off"
        enterKeyHint="search"
        onChange={(event) => onText(event.target.value)}
      />
    </label>
  );
}
