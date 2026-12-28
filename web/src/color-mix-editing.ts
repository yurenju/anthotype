import type { MixAmount } from './color-mix.ts';
import type { MixColor } from './params.ts';
import { Store, useStore } from './store.ts';

/** What of the mix is shown to be changed. */
const editing = new Store<{
  color: MixColor;
  /** Only a phone shows one at a time. */
  amount: MixAmount;
}>({ color: 'blue', amount: 'saturation' });

export const useMixEditing = <S>(select: (state: ReturnType<typeof editing.get>) => S): S =>
  useStore(editing, select);

export const selectColor = (color: MixColor) => editing.set({ color });
export const selectAmount = (amount: MixAmount) => editing.set({ amount });
