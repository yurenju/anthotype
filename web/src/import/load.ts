// The program for imports is large, so it comes when someone needs it.
import { reopenPage } from '../program.ts';
import type { importer } from './importer.ts';
import { imports } from './status.ts';

type Importer = typeof importer;
let loaded: Importer | null = null;

export const loadImporter = async (): Promise<Importer> =>
  (loaded ??= (await import('./importer.ts')).importer);

/** For buttons that are there without it. The panel of the backup says when it did not load. */
export async function withImporter(work: (importer: Importer) => unknown): Promise<void> {
  // Without waiting when it is there, so that a button works at once.
  if (loaded) return void work(loaded);
  let importer: Importer;
  try {
    importer = await loadImporter();
  } catch (thrown) {
    console.warn(thrown);
    return imports.set({ problem: 'PROGRAM_NOT_LOADED' });
  }
  work(importer);
}

/** For someone who asks to try again. */
export async function restartImporter(): Promise<void> {
  await withImporter((importer) => importer.start());
  if (!loaded) await reopenPage();
}
