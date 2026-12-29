import { Check, Plus, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { askForAlbum, putSelected, recentAlbums, takeOutSelected } from '../../albums/here.ts';
import { chooseAlbums } from '../../albums/summary.ts';
import { useAlbums } from '../../albums/this-page.ts';
import { useOpenAlbum } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import { useLibrary } from '../../library/library.ts';
import { selection, useSelection } from '../../library/selecting.ts';
import { ICON } from '../icon.ts';
import { Popup } from '../Popup.tsx';
import { describeSummary } from './AlbumsPage.tsx';
import { Cover } from './Cover.tsx';
import barStyles from '../TopBar.module.css';
import styles from './albums.module.css';

/** Starts open, because it only loads when someone presses the button. */
export function AlbumPanel({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(true);
  const album = useOpenAlbum();
  const list = useLibrary((state) => state.list);
  const isListComplete = useLibrary((state) => state.isComplete);
  const albums = useAlbums((state) => state.albums);
  const areAlbumsKnown = useAlbums((state) => state.isComplete);
  const mask = useSelection((state) => state.mask);
  const [recent] = useState(recentAlbums.get);
  const choices = useMemo(
    () =>
      list
        ? chooseAlbums(albums, list, isListComplete && areAlbumsKnown, selection.ids, recent)
        : [],
    // The selection knows its photos by itself.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [albums, list, isListComplete, areAlbumsKnown, mask, recent],
  );
  return (
    <Popup
      trigger={trigger}
      className={barStyles.button}
      title="相簿"
      side="top"
      align="center"
      open={open}
      onOpenChange={setOpen}
    >
      {album !== null && (
        <button type="button" className={styles.action} onClick={() => takeOutSelected(album)}>
          <X {...ICON} />
          從這本移出
        </button>
      )}
      <button
        type="button"
        className={styles.action}
        onClick={() => {
          setOpen(false);
          askForAlbum();
        }}
      >
        <Plus {...ICON} />
        放進新相簿
      </button>
      <ul className={styles.choices}>
        {choices.map((choice) => (
          <li key={choice.id}>
            <button
              type="button"
              className={styles.choice}
              aria-pressed={choice.isIn}
              onClick={() => (choice.isIn ? takeOutSelected(choice.id) : putSelected(choice.id))}
            >
              <Cover photo={choice.cover} />
              <span>
                <b>{choice.name}</b>
                <small>
                  {choice.chosen > 0 && !choice.isIn
                    ? `選到的有 ${describeAmount(choice.chosen)}在裡面`
                    : choice.isKnown
                      ? describeAmount(choice.amount)
                      : describeSummary(choice)}
                </small>
              </span>
              {choice.isIn && <Check {...ICON} />}
            </button>
          </li>
        ))}
      </ul>
      {!areAlbumsKnown && <p className={styles.note}>相簿還沒下載完</p>}
    </Popup>
  );
}
