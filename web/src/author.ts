// Which device has made a step. Only names it for its owner: nothing else is
// known about it.

export interface Author {
  /** Random, and the same for all visits. */
  device: string;
  kind: 'phone' | 'computer';
}

const KEY = 'anthotype-device';

/** Without storage, each visit counts as another device. */
export function readAuthor(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  isPhone: boolean,
): Author {
  let device: string | null = null;
  try {
    device = storage.getItem(KEY);
    if (!device) storage.setItem(KEY, (device = crypto.randomUUID()));
  } catch (thrown) {
    console.warn(thrown);
  }
  return { device: device ?? crypto.randomUUID(), kind: isPhone ? 'phone' : 'computer' };
}

const KINDS: Record<Author['kind'], string> = { phone: '手機', computer: '電腦' };

/** How someone at the device `me` would call it. */
export function nameAuthor(author: Author, me: Author): string {
  const name = KINDS[author.kind];
  return author.kind === me.kind && author.device !== me.device ? `另一台${name}` : name;
}
