import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { offlinePage } from './offline-build.ts';

function commit(): string {
  try {
    // Not `--short`, whose length depends on the repository.
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).slice(0, 7);
  } catch {
    return 'unknown';
  }
}

const EDIT_PAGE = 'edit-page.html';

/**
 * `vite build --mode pages` is for hosts that only have files, such as GitHub
 * Pages. There is no library without the Worker, so the edit page is the start
 * page. After `offlinePage`, which has the same order and needs the page.
 */
const editPageFirst = (): Plugin => ({
  name: 'edit-page-first',
  enforce: 'post',
  generateBundle: {
    order: 'post',
    handler(_, files) {
      const page = files[EDIT_PAGE];
      if (page?.type !== 'asset') return this.error(`${EDIT_PAGE} is missing`);
      this.emitFile({ type: 'asset', fileName: 'index.html', source: page.source });
      delete files[EDIT_PAGE];
    },
  },
});

/** For devices that have installed the edit page, which was at `./edit`. */
const libraryAtOldAddress = (): Plugin => ({
  name: 'library-at-old-address',
  enforce: 'post',
  generateBundle(_, files) {
    const page = files['index.html'];
    if (page?.type !== 'asset') return this.error('index.html is missing');
    this.emitFile({ type: 'asset', fileName: 'edit.html', source: page.source });
  },
});

/** What an open page compares itself with, see src/offline/updater.ts. */
const versionFile = (commit: string): Plugin => ({
  name: 'version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ commit }) });
  },
});

export default defineConfig(({ mode }) => {
  const isPages = mode === 'pages';
  // Next to the library, the edit page is only for tests of editing.
  const pages = [...(isPages ? [] : ['index.html']), EDIT_PAGE, 'folder-test.html'];
  const version = commit();
  return {
    // Relative, because GitHub Pages serves the site from a subfolder.
    base: './',
    define: {
      __COMMIT__: JSON.stringify(version),
      __HAS_LIBRARY__: JSON.stringify(!isPages),
      // `pnpm dev:cloud` shows changes after a reload, so nothing may be stored.
      __HAS_OFFLINE__: JSON.stringify(!process.env.ANTHOTYPE_NO_OFFLINE),
    },
    // `offlinePage` has to see the page before that is renamed.
    plugins: isPages
      ? [offlinePage({ page: EDIT_PAGE, addresses: ['./', './index.html'] }), editPageFirst()]
      : [
          offlinePage({
            page: 'index.html',
            addresses: ['./', './index.html', './edit', './edit.html'],
            // The app that was installed from the edit page is this one now.
            id: '/edit',
          }),
          libraryAtOldAddress(),
          versionFile(version),
        ],
    build: {
      target: 'es2023',
      rolldownOptions: {
        input: pages.map((page) => fileURLToPath(new URL(page, import.meta.url))),
      },
    },
    worker: {
      format: 'es',
      // A service worker only takes care of the workers whose own address starts
      // with its scope. Devices with the old edit page still have one for
      // `./edit`, which then stores and serves the library.
      rolldownOptions: { output: { entryFileNames: 'edit-workers/[name]-[hash].js' } },
    },
  };
});
