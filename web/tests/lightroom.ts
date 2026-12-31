// A folder of Lightroom Classic for the browser. All of it is made up.
import type { Page } from '@playwright/test';
import { makeCatalog, type MadeCatalog } from '../src/lightroom/testing/catalog.ts';
import type { Files } from './photos.ts';

/** The window that asks for a folder is not part of the page, so it gets these at once. */
export async function putLightroomFolders(page: Page, made: MadeCatalog, photos: Files) {
  const { catalog } = makeCatalog(made);
  const content = (files: Files) =>
    Object.entries(files).map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]);
  const folders = {
    'lightroom-catalog': content({ 'My Catalog.lrcat': catalog }),
    'lightroom-photos': content(photos),
  };
  await page.evaluate(async (folders) => {
    const top = await navigator.storage.getDirectory();
    for (const [name, files] of Object.entries(folders)) {
      for (const [path = '', base64 = ''] of files) {
        const parts = [name, ...path.split('/')];
        let folder = top;
        for (const part of parts.slice(0, -1)) {
          folder = await folder.getDirectoryHandle(part, { create: true });
        }
        const file = await folder.getFileHandle(parts.at(-1) ?? '', { create: true });
        const writable = await file.createWritable();
        await writable.write(await (await fetch(`data:;base64,${base64}`)).arrayBuffer());
        await writable.close();
      }
    }
  }, folders);
}

/** Call it before the page opens. */
export const answerPicker = (page: Page) =>
  page.addInitScript(() => {
    window.showDirectoryPicker = async ({ id }) => {
      const top = await navigator.storage.getDirectory();
      return (await top.getDirectoryHandle(id)) as unknown as ReturnType<
        typeof window.showDirectoryPicker
      >;
    };
  });
