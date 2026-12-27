// Finds out what a web app can do with the camera folder of a phone. Only an
// experiment: the real app shares nothing with this page but `photo-files.ts`.
import {
  type Choice,
  formatOf,
  isPhoto,
  namePatterns,
  pairedShots,
  selectNew,
} from './photo-files.ts';

type Access = PermissionState | 'unsupported';

// Not in the DOM types of TypeScript, because only Chromium has them.
interface Folder extends FileSystemDirectoryHandle {
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
}
interface Observer {
  observe(folder: Folder, options: { recursive: boolean }): Promise<void>;
  disconnect(): void;
}
declare global {
  interface Window {
    showDirectoryPicker?(options: { id: string; mode: 'read' }): Promise<Folder>;
    FileSystemObserver?: new (callback: (records: { type: string }[]) => void) => Observer;
  }
}

/** One time that the page was opened, or came back to the front. */
interface Visit {
  at: string;
  reason: 'open' | 'return';
  /** Before asking the user: `granted` means that no tap was needed. */
  access: Access;
}

/** Kept between visits. */
interface Saved {
  folder: Folder | null;
  pickedAt: string | null;
  /** Files that were in the folder when it was chosen. */
  known: Set<string>;
  choice: Choice;
  visits: Visit[];
  /** Times when the user had to agree again, and the answer. */
  requests: { at: string; answer: Access }[];
}

interface Scan {
  at: string;
  listMs: number;
  files: number;
  /** Files with the name of another file in the same folder. */
  sameName: number;
  folders: number;
  jpg: number;
  dng: number;
  paired: number;
  patterns: Record<string, number>;
  /** What some files really are, whatever their name says. */
  samples: { pattern: string; type: string; content: string; bytes: number }[];
  /** Asking for the DNG of a JPEG by its name, without listing. */
  dngByName: Record<string, number>;
  /** Asking for the size and date of some files. */
  metadata: { files: number; ms: number };
  added: { jpg: number; dng: number };
  /** Reading the newest added file completely. */
  read: { format: string | null; bytes: number; ms: number; ageSeconds: number } | null;
}

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element('status');
const scanButton = element<HTMLButtonElement>('scan');
const pickButton = element<HTMLButtonElement>('pick');
const now = () => new Date().toISOString();
const since = (start: number) => Math.round(performance.now() - start);

const errors: string[] = [];
const observer: { state: string; events: { at: string; types: string[]; page: string }[] } = {
  state: 'FileSystemObserver' in window ? 'not started' : 'unsupported',
  events: [],
};
let scan: Scan | null = null;
let activeObserver: Observer | null = null;
let saved: Saved = {
  folder: null,
  pickedAt: null,
  known: new Set(),
  choice: 'dng',
  visits: [],
  requests: [],
};

const wait = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function openStore(): Promise<IDBObjectStore> {
  const request = indexedDB.open('folder-test', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('saved');
  const database = await wait(request);
  return database.transaction('saved', 'readwrite').objectStore('saved');
}

const save = async () => wait((await openStore()).put(saved, 'saved'));

function showReport(): void {
  // Lists every field on purpose: file names must never get in here.
  const report = {
    folderTestVersion: 2,
    commit: __COMMIT__,
    browser: navigator.userAgent,
    installed: matchMedia('(display-mode: standalone)').matches,
    picker: 'showDirectoryPicker' in window,
    folder: saved.folder?.name ?? null,
    pickedAt: saved.pickedAt,
    choice: saved.choice,
    visits: saved.visits,
    requests: saved.requests,
    observer,
    scan,
    errors,
  };
  element<HTMLTextAreaElement>('report').value = JSON.stringify(report, null, 1);
}

function fail(step: string, error: unknown): void {
  const { name, message } = error as Error;
  errors.push(`${step}: ${name}: ${message}`);
  status.textContent = `失敗：${step}，${name}`;
}

async function listFiles(folder: Folder) {
  const files = new Map<string, FileSystemFileHandle>();
  let folders = 0;
  let sameName = 0;
  const visit = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === 'file') {
        if (files.has(prefix + name)) sameName++;
        files.set(prefix + name, handle as FileSystemFileHandle);
      } else if (!name.startsWith('.')) {
        folders++;
        await visit(handle as FileSystemDirectoryHandle, `${prefix}${name}/`);
      }
    }
  };
  await visit(folder, '');
  return { files, folders, sameName };
}

/** The first bytes tell the format. A DNG starts like a TIFF. */
async function contentOf(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...bytes);
  if (text.startsWith('\xff\xd8')) return 'jpeg';
  if (text.startsWith('II*\0') || text.startsWith('MM\0*')) return 'tiff';
  return text.slice(4, 8) === 'ftyp' ? 'mp4' : 'other';
}

/** Up to three files of every naming pattern. */
async function readSamples(files: Map<string, FileSystemFileHandle>): Promise<Scan['samples']> {
  const samples: Scan['samples'] = [];
  const counts = new Map<string, number>();
  for (const [path, handle] of files) {
    const pattern = Object.keys(namePatterns([path]))[0] as string;
    const count = counts.get(pattern) ?? 0;
    if (count === 3) continue;
    counts.set(pattern, count + 1);
    try {
      const file = await handle.getFile();
      const content = await contentOf(file);
      samples.push({ pattern, type: file.type, content, bytes: file.size });
    } catch (error) {
      samples.push({ pattern, type: '', content: (error as Error).name, bytes: 0 });
    }
  }
  return samples;
}

async function findDngByName(folder: Folder, photos: string[]): Promise<Scan['dngByName']> {
  const results: Scan['dngByName'] = {};
  const raw = photos.filter((path) => /^PXL_[^/]*\.RAW-01\./.test(path)).slice(0, 5);
  for (const path of raw) {
    for (const ending of ['.RAW-02.ORIGINAL.dng', '.RAW-02.dng', '.RAW-01.dng', '.dng']) {
      let result = 'found';
      try {
        await folder.getFileHandle(path.replace(/\.RAW-01\..*$/, ending));
      } catch (error) {
        result = (error as Error).name;
      }
      results[`${ending} ${result}`] = (results[`${ending} ${result}`] ?? 0) + 1;
    }
  }
  return results;
}

const count = (paths: string[], format: string) =>
  paths.filter((path) => formatOf(path) === format).length;

async function scanFolder(folder: Folder, isFirst: boolean): Promise<void> {
  status.textContent = '掃描中';
  let start = performance.now();
  const { files, folders, sameName } = await listFiles(folder);
  const listMs = since(start);
  const paths = [...files.keys()];
  if (isFirst) saved.known = new Set(paths);
  const photos = paths.filter(isPhoto);
  const added = selectNew(paths, saved.known, saved.choice);

  const sample = photos.slice(-50);
  start = performance.now();
  for (const path of sample) await files.get(path)?.getFile();
  const metadata = { files: sample.length, ms: since(start) };

  const opened: { path: string; file: File }[] = [];
  for (const path of added) {
    const file = await files.get(path)?.getFile();
    if (file) opened.push({ path, file });
  }
  opened.sort((a, b) => b.file.lastModified - a.file.lastModified);
  let read: Scan['read'] = null;
  const newest = opened[0];
  if (newest) {
    start = performance.now();
    const { byteLength } = await newest.file.arrayBuffer();
    read = {
      format: formatOf(newest.path),
      bytes: byteLength,
      ms: since(start),
      ageSeconds: Math.round((Date.now() - newest.file.lastModified) / 1000),
    };
  }

  scan = {
    at: now(),
    listMs,
    files: paths.length,
    sameName,
    folders,
    jpg: count(photos, 'jpg'),
    dng: count(photos, 'dng'),
    paired: pairedShots(paths).size,
    patterns: namePatterns(paths),
    samples: await readSamples(files),
    dngByName: await findDngByName(folder, photos),
    metadata,
    added: { jpg: count(added, 'jpg'), dng: count(added, 'dng') },
    read,
  };
  element('files').replaceChildren(
    ...opened.map(({ path, file }) => {
      const item = document.createElement('li');
      item.textContent = `${path}（${(file.size / 1e6).toFixed(1)} MB）`;
      return item;
    }),
  );
  status.textContent = isFirst
    ? `已記住資料夾，裡面有 ${photos.length} 張。現在去拍一張，再回到這一頁。`
    : `掃描完成，新照片 ${added.length} 張，列出檔案花了 ${listMs} 毫秒。`;
}

async function observe(folder: Folder): Promise<void> {
  if (!window.FileSystemObserver || activeObserver) return;
  try {
    activeObserver = new window.FileSystemObserver((records) => {
      const types = records.map((record) => record.type);
      observer.events.push({ at: now(), types, page: document.visibilityState });
      showReport();
    });
    await activeObserver.observe(folder, { recursive: true });
    observer.state = 'watching';
  } catch (error) {
    observer.state = `failed: ${(error as Error).name}: ${(error as Error).message}`;
  }
}

// One at a time: coming back to the page can happen during a scan.
let queue = Promise.resolve();
function run(step: string, action: () => Promise<void>): Promise<void> {
  queue = queue.then(async () => {
    pickButton.disabled = scanButton.disabled = true;
    try {
      await action();
      await save();
    } catch (error) {
      fail(step, error);
    }
    pickButton.disabled = scanButton.disabled = false;
    scanButton.hidden = !saved.folder;
    showReport();
  });
  return queue;
}

/** Scans without a tap when the browser still allows it. */
async function visit(reason: Visit['reason']): Promise<void> {
  const { folder } = saved;
  if (!folder) return;
  const access = (await folder.queryPermission?.({ mode: 'read' })) ?? 'unsupported';
  saved.visits.push({ at: now(), reason, access });
  // Saved before scanning, so that a failed scan does not lose it.
  await save();
  if (access === 'granted') {
    scanButton.textContent = '重新掃描';
    await scanFolder(folder, false);
    await observe(folder);
  } else {
    scanButton.textContent = '再次同意並掃描';
    status.textContent = '瀏覽器要你再同意一次才能讀資料夾。';
  }
}

pickButton.addEventListener('click', async () => {
  // Called before anything else is awaited: the picker needs a fresh tap.
  let folder: Folder;
  try {
    if (!window.showDirectoryPicker) throw new Error('showDirectoryPicker is missing');
    folder = await window.showDirectoryPicker({ id: 'camera', mode: 'read' });
  } catch (error) {
    fail('選擇資料夾', error);
    showReport();
    return;
  }
  await run('第一次掃描', async () => {
    activeObserver?.disconnect();
    activeObserver = null;
    await scanFolder(folder, true);
    saved.folder = folder;
    saved.pickedAt = now();
    saved.visits = [];
    saved.requests = [];
    await observe(folder);
  });
});

scanButton.addEventListener('click', async () => {
  const { folder } = saved;
  if (!folder) return;
  let answer: Access;
  try {
    const before = await folder.queryPermission?.({ mode: 'read' });
    answer = (await folder.requestPermission?.({ mode: 'read' })) ?? 'unsupported';
    if (before !== 'granted') saved.requests.push({ at: now(), answer });
  } catch (error) {
    fail('再次同意', error);
    showReport();
    return;
  }
  await run('重新掃描', async () => {
    if (answer !== 'granted') {
      status.textContent = '沒有取得同意，所以沒有掃描。';
      return;
    }
    scanButton.textContent = '重新掃描';
    await scanFolder(folder, false);
    await observe(folder);
  });
});

for (const input of document.querySelectorAll<HTMLInputElement>('input[name=format]')) {
  input.addEventListener('change', () =>
    run('切換格式', async () => {
      saved.choice = input.value as Choice;
      const access = await saved.folder?.queryPermission?.({ mode: 'read' });
      if (saved.folder && access === 'granted') await scanFolder(saved.folder, false);
    }),
  );
}

element('copy').addEventListener('click', async () => {
  const report = element<HTMLTextAreaElement>('report');
  try {
    await navigator.clipboard.writeText(report.value);
    element('copy').textContent = '已複製';
  } catch {
    report.select();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void run('回到頁面', () => visit('return'));
});

await run('打開頁面', async () => {
  saved = (await wait((await openStore()).get('saved'))) ?? saved;
  const input = document.querySelector<HTMLInputElement>(`input[value=${saved.choice}]`);
  if (input) input.checked = true;
  status.textContent = window.showDirectoryPicker
    ? '還沒選資料夾。'
    : '這個瀏覽器不能選資料夾，請用 Chrome。';
  await visit('open');
});
