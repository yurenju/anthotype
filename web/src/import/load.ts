// The program for imports is large, so it comes when someone needs it.
import { reopenPage } from '../program.ts';
import type { importer } from './importer.ts';
import { imports } from './status.ts';

/** With other arguments, a test can see what happens when it does not load. */
export function createLoader<T extends { start(): unknown }>(
  load: () => Promise<T>,
  reopen: () => Promise<void>,
) {
  let loaded: T | null = null;
  const loadImporter = async (): Promise<T> => (loaded ??= await load());

  /** For buttons that are there without it. The panel of the backup says when it did not load. */
  async function withImporter(work: (importer: T) => unknown): Promise<void> {
    // Without waiting when it is there, so that a button works at once.
    if (loaded) return void work(loaded);
    let importer: T;
    try {
      importer = await loadImporter();
    } catch (thrown) {
      console.warn(thrown);
      return imports.set({ problem: 'PROGRAM_NOT_LOADED' });
    }
    work(importer);
  }

  /** For someone who asks to try again. */
  async function restartImporter(): Promise<void> {
    await withImporter((importer) => importer.start());
    if (!loaded) await reopen();
  }

  return { loadImporter, withImporter, restartImporter };
}

export const { loadImporter, withImporter, restartImporter } = createLoader<typeof importer>(
  async () => (await import('./importer.ts')).importer,
  reopenPage,
);
