// What tests and measurements of the library with 22,000 photos wait for.
import type { Page } from '@playwright/test';

/** Every thumbnail on the screen has been drawn, and there are some. */
export const waitForThumbnails = (page: Page) =>
  page.waitForFunction(() => {
    const scroller = document.querySelector('main');
    if (!scroller?.querySelector('img')) return false;
    const { top, bottom } = scroller.getBoundingClientRect();
    const visible = [...scroller.querySelectorAll<HTMLImageElement>('img:not([hidden])')].filter(
      (image) => {
        const box = image.getBoundingClientRect();
        return box.bottom > top && box.top < bottom;
      },
    );
    // Before that, the page has only colors.
    return visible.length > 5 && visible.every((image) => image.complete && image.naturalWidth > 0);
  });

export const waitForList = (page: Page) =>
  page.waitForFunction(() => {
    const state = window.__library?.getState();
    return state?.photos === 22_000 && !state.isRefreshing;
  });
