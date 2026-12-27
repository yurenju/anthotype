import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  // Relative, because GitHub Pages serves the site from a subfolder.
  base: './',
  define: { __COMMIT__: JSON.stringify(commit()) },
  build: {
    target: 'es2023',
    rolldownOptions: {
      input: ['index.html', 'library.html', 'folder-test.html'].map((page) =>
        fileURLToPath(new URL(page, import.meta.url)),
      ),
    },
  },
  worker: { format: 'es' },
});
