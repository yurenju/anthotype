import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { offlineEditPage } from './offline-build.ts';

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * `vite build --mode pages` is for hosts that only have files, such as GitHub
 * Pages. There is no library without the Worker, so the edit page is the start
 * page and has no link to it.
 */
const editPageFirst = (): Plugin => ({
  name: 'edit-page-first',
  enforce: 'post',
  generateBundle(_, files) {
    const page = files['edit.html'];
    if (page?.type !== 'asset') return this.error('edit.html is missing');
    this.emitFile({ type: 'asset', fileName: 'index.html', source: page.source });
    delete files['edit.html'];
  },
});

export default defineConfig(({ mode }) => {
  const isPages = mode === 'pages';
  const pages = [...(isPages ? [] : ['index.html']), 'edit.html', 'folder-test.html'];
  return {
    // Relative, because GitHub Pages serves the site from a subfolder.
    base: './',
    define: {
      __COMMIT__: JSON.stringify(commit()),
      __HAS_LIBRARY__: JSON.stringify(!isPages),
    },
    // It has to see the page before that is renamed.
    plugins: [offlineEditPage(isPages), ...(isPages ? [editPageFirst()] : [])],
    build: {
      target: 'es2023',
      rolldownOptions: {
        input: pages.map((page) => fileURLToPath(new URL(page, import.meta.url))),
      },
    },
    worker: {
      format: 'es',
      // A service worker only takes care of the workers whose own address starts
      // with its scope, which is `./edit`, see src/offline/surroundings.ts.
      rolldownOptions: { output: { entryFileNames: 'edit-workers/[name]-[hash].js' } },
    },
  };
});
