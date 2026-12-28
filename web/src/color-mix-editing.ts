import { signed } from './adjustments.ts';
import { editor, showToast } from './app.ts';
import { COLOR_NAMES, MIX_AMOUNTS, type MixAmount, pulledColors } from './color-mix.ts';
import type { MixColor } from './params.ts';
import { type Pull, startPull } from './pulling.ts';
import { Store, useStore } from './store.ts';

/** What of the mix is shown to be changed. */
const editing = new Store<{
  color: MixColor;
  /** What a phone shows, and what dragging on the photo changes. */
  amount: MixAmount;
}>({ color: 'blue', amount: 'saturation' });

export const useMixEditing = <S>(select: (state: ReturnType<typeof editing.get>) => S): S =>
  useStore(editing, select);

export const pickedColor = (): MixColor => editing.get().color;
export const selectColor = (color: MixColor) => editing.set({ color });
export const selectAmount = (amount: MixAmount) => editing.set({ amount });

/** Steps of a slider per pixel. */
const PULL_SPEED = 0.5;

/** Starts to change the colors of a place, which `Editor.pickColors` explains. */
export const startMixPull = (x: number, y: number, width: number): Pull | null =>
  startPull(
    () => editor.pickColors(x, y, width),
    (found) => {
      const colors = pulledColors(found);
      const [most] = colors;
      if (!most) {
        showToast('這裡幾乎沒有顏色', 1500);
        return null;
      }
      selectColor(most.color);
      const { amount } = editing.get();
      const label = MIX_AMOUNTS.find(({ id }) => id === amount)?.label;
      const before = editor.state.params;
      const names = colors.map(({ color }) => COLOR_NAMES[color]).join('、');
      return {
        move: (up) => {
          const colorMix = { ...before.colorMix };
          const texts = colors.map(({ color, share }) => {
            const value = Math.round(colorMix[color][amount] + up * PULL_SPEED * share);
            const kept = Math.min(Math.max(value, -100), 100);
            colorMix[color] = { ...colorMix[color], [amount]: kept };
            return `${COLOR_NAMES[color]} ${signed(0)(kept)}`;
          });
          editor.setParams({ ...before, colorMix });
          showToast(`${label}：${texts.join('、')}`);
        },
        end: () => editor.commit(`混色 ${names} ${label}`),
        cancel: () => {},
      };
    },
  );
