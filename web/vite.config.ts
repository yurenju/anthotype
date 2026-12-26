import { execFileSync } from 'node:child_process';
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
  build: { target: 'es2023' },
  worker: { format: 'es' },
});
