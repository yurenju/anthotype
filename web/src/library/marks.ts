// Marking on this page.
import type { PhotoFields } from '../../../shared/library.ts';
import { outbox } from '../outbox/this-page.ts';
import { clock } from '../page.ts';
import { useStore } from '../store.ts';
import { address, switchPhoto } from './address.ts';
import { library } from './library.ts';
import { Marking } from './marking.ts';
import type { PhotoList } from './photo-list.ts';
import { previews } from './previews.ts';

/** From the list, or from its details before the list has come that far. */
export function marksOf(list: PhotoList | null, id: string): PhotoFields | null {
  const index = list?.indexOf(id) ?? -1;
  if (list && index >= 0) return list.at(index);
  const photo: Partial<PhotoFields> | null | undefined = previews.store.get().opened.get(id)?.photo;
  // An older page may have kept them without marks.
  return photo ? { flag: 0, stars: 0, ...photo, ...outbox.valuesOf(id) } : null;
}

/** There is one for the page. */
export const marking = new Marking({
  ...{ outbox, clock },
  marksOf: (ids) => {
    const { list } = library.state;
    const places = list?.indexesOf(ids) ?? [];
    return new Map(
      ids.flatMap((id, i) => {
        const place = places[i] ?? -1;
        const marks = list && place >= 0 ? list.at(place) : marksOf(null, id);
        return marks ? [[id, marks]] : [];
      }),
    );
  },
  goTo: (id) => {
    const { photo } = address.get();
    if (photo !== null && photo !== id) switchPhoto(id);
  },
});
export const useMarkHint = () => useStore(marking.hint, (hint) => hint);

/** For the keys, which belong to the field that someone writes in. */
export const isTyping = ({ target }: Event): boolean =>
  target instanceof Element &&
  target.closest('input, textarea, select, [contenteditable]') !== null;
