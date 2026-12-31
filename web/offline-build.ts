// Adds what a page needs to open without a network and to be installed: a
// service worker that knows every file of this build, and a manifest.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin, type Rolldown } from 'vite';
import type { Version } from './src/offline/files.ts';

/** The name is from when only the edit page had one. Installed apps still ask for it. */
const MANIFEST = 'edit.webmanifest';

type Files = Rolldown.OutputBundle;

const textOf = (file: Files[string] | undefined): string => {
  if (!file) return '';
  if (file.type === 'chunk') return file.code;
  return typeof file.source === 'string' || /\.(css|js)$/.test(file.fileName)
    ? file.source.toString()
    : '';
};

/** With a hash in their names, so that none of them is named by chance. */
const FOLDERS = /^(assets|edit-workers)\//;

const namedIn = (text: string, files: Files): string[] =>
  Object.keys(files).filter((name) => FOLDERS.test(name) && text.includes(path.basename(name)));

/** Most people never open a HEIC, so its decoder is not for everyone. */
const HEIC = /^assets\/web-heic_bg-/;
/**
 * The same goes for SQLite and the worker that reads catalogs of Lightroom with
 * it. They are not stored at all, because that import needs the network anyway.
 */
const LIGHTROOM = /^(assets\/sqlite3|edit-workers\/catalog\.worker-)/;

/**
 * Follows the names from the page through everything it loads, which also finds
 * the workers and what they load. Other pages of the build are not part of it.
 */
function findFiles(page: string, files: Files): string[] {
  const found = new Set(namedIn(page, files));
  // Grows while it is read.
  for (const name of found) for (const next of namedIn(textOf(files[name]), files)) found.add(next);
  return [...found].filter((name) => !HEIC.test(name) && !LIGHTROOM.test(name)).toSorted();
}

/** One script without imports, which every browser with service workers understands. */
async function buildWorker(version: Version, mode: string): Promise<string> {
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    mode,
    define: { __VERSION__: JSON.stringify(version) },
    build: {
      write: false,
      target: 'es2023',
      rolldownOptions: {
        input: fileURLToPath(new URL('src/offline/worker.ts', import.meta.url)),
        output: { format: 'iife' },
      },
    },
  });
  const [output] = Array.isArray(result) ? result : [result];
  if (!output || !('output' in output)) throw new Error('the service worker was not built');
  return output.output[0].code;
}

interface Options {
  /** The file of the page. */
  page: string;
  /** Where it can be opened. The first one is where an installed app starts. */
  addresses: string[];
  /** Which app this is, for devices that have installed it from another address. */
  id?: string;
}

export const offlinePage = ({ page: file, addresses: pages, id: app }: Options): Plugin => {
  let mode = 'production';
  return {
    name: 'offline-page',
    apply: 'build',
    enforce: 'post',
    configResolved: (config) => {
      ({ mode } = config);
    },
    transformIndexHtml: {
      order: 'post',
      handler: (_, { filename }) =>
        path.basename(filename) === file
          ? [{ tag: 'link', attrs: { rel: 'manifest', href: `./${MANIFEST}` }, injectTo: 'head' }]
          : [],
    },
    generateBundle: {
      // Vite writes the styles of code that is loaded later into that code in its
      // own `generateBundle`, which is after those of plugins without an order.
      order: 'post',
      async handler(_, files) {
        const page = textOf(files[file]);
        if (!page) return this.error(`${file} is missing`);
        const list = findFiles(page, files);
        const id = createHash('sha256').update(page).update(list.join()).digest('hex').slice(0, 16);
        const heic = Object.keys(files).find((name) => HEIC.test(name));
        if (!heic) return this.error('the decoder for HEIC is missing');
        const version = { id, pages, named: namedIn(page, files), files: list, heic };
        this.emitFile({
          type: 'asset',
          fileName: 'offline.js',
          source: await buildWorker(version, mode),
        });
        const icon = (name: string, size: number, purpose: string) => ({
          ...{ src: `./${name}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose },
        });
        const manifest = {
          ...(app && { id: app }),
          ...{ start_url: pages[0], scope: './', name: 'anthotype', short_name: 'anthotype' },
          ...{ lang: 'zh-Hant', display: 'standalone' },
          ...{ background_color: '#1b1b1b', theme_color: '#262626' },
          icons: [
            icon('icon-192', 192, 'any'),
            icon('icon-512', 512, 'any'),
            icon('icon-maskable-512', 512, 'maskable'),
          ],
        };
        this.emitFile({ type: 'asset', fileName: MANIFEST, source: JSON.stringify(manifest) });
      },
    },
  };
};
