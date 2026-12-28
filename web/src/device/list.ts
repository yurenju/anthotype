// How the list of the photos on this device is put together.
import type { DevicePhoto } from './records.ts';

export interface Group<P> {
  title: '今天' | '昨天' | '更早';
  photos: P[];
}

/** The last one that was edited comes first. */
export const sortPhotos = <P extends DevicePhoto>(photos: readonly P[]): P[] =>
  photos.toSorted((a, b) => b.editedAt - a.editedAt);

/** By the calendar of this device. Leaves out what is empty. */
export function groupPhotos<P extends DevicePhoto>(sorted: readonly P[], now: number): Group<P>[] {
  const today = new Date(now);
  const [year, month, day] = [today.getFullYear(), today.getMonth(), today.getDate()];
  const [thisMorning, yesterday] = [day, day - 1].map((day) =>
    new Date(year, month, day).getTime(),
  ) as [number, number];
  const titleOf = ({ editedAt }: DevicePhoto): Group<P>['title'] => {
    if (editedAt >= thisMorning) return '今天';
    return editedAt >= yesterday ? '昨天' : '更早';
  };
  const groups: Group<P>[] = [];
  for (const photo of sorted) {
    const title = titleOf(photo);
    const last = groups.at(-1);
    if (last?.title === title) last.photos.push(photo);
    else groups.push({ title, photos: [photo] });
  }
  return groups;
}

/** What their originals take here. Of some, only the steps are stored. */
export const bytesOf = (photos: readonly DevicePhoto[]): number =>
  photos.reduce((sum, { file, size }) => sum + (file ? size : 0), 0);
