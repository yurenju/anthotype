// `pnpm samples:report`: downloads the public samples, decodes each one and
// writes a report as JSON and Markdown. Problems with single files are part of
// the report. The exit code is 1 only when a file could not be fetched intact.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { root, runOrExit } from './tools.ts';

interface Sample {
  /** What the camera is called, for the report. */
  camera: string;
  url: string;
  /** Must be CC0-1.0. Checked by hand for every file. */
  license: string;
  sha256: string;
}

interface Survey {
  width: number;
  height: number;
  whiteBalance: { source: string; neutral: number[] };
  warnings: string[];
  colorCast: [number, number] | null;
}

interface Result {
  camera: string;
  url: string;
  outcome: 'ok' | 'color-cast' | 'unsupported-for-now' | 'failed' | 'download-failed';
  /** Error code when it is not `ok`. */
  code?: string;
  message?: string;
  survey?: Survey;
}

/**
 * Cameras tune colors to taste, which moves the average a few units. A wrong
 * white balance or matrix moves it more than this.
 */
const MAX_CAST = 12;

const { values } = parseArgs({
  options: {
    manifest: { type: 'string', default: path.join(root, 'public-samples.json') },
    out: { type: 'string', default: path.join(root, 'out/public-samples') },
  },
});
const samples: Sample[] = JSON.parse(readFileSync(values.manifest, 'utf8'));
mkdirSync(values.out, { recursive: true });
await runOrExit('cargo', ['build', '--quiet', '-p', 'anthotype']);

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

async function download(url: string): Promise<Uint8Array> {
  // The server closes idle connections, so the first try can hit a dead one.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      if (attempt === 3) {
        const cause = error instanceof Error ? (error.cause ?? error) : error;
        throw ['DOWNLOAD_FAILED', String(cause)];
      }
    }
  }
}

/** Returns the local path. Throws `[code, message]`. */
async function fetchSample(sample: Sample): Promise<string> {
  if (sample.license !== 'CC0-1.0') throw ['LICENSE', `the license is ${sample.license}`];
  const extension = path.extname(new URL(sample.url).pathname);
  const file = path.join(values.out, sample.sha256 + extension);
  if (existsSync(file) && sha256(readFileSync(file)) === sample.sha256) return file;
  const data = await download(sample.url);
  const actual = sha256(data);
  if (actual !== sample.sha256) {
    throw ['HASH_MISMATCH', `expected ${sample.sha256}, got ${actual}`];
  }
  // Only complete files get the final name.
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
  return file;
}

function survey(file: string): Omit<Result, 'camera' | 'url'> {
  const binary = path.join(root, 'target/debug/anthotype');
  const run = spawnSync(binary, ['survey', file], { encoding: 'utf8', timeout: 120_000 });
  if (run.status !== 0) {
    // rawler may print a crash message before the error.
    const last = run.stderr.trim().split('\n').at(-1) ?? '';
    if (!last.startsWith('{')) {
      const message = `ended with ${run.signal ?? run.status}: ${last}`;
      return { outcome: 'failed', code: 'DECODER_CRASHED', message };
    }
    const { code = 'INTERNAL', message } = JSON.parse(last);
    const later = code === 'RAW_SENSOR_UNSUPPORTED';
    return { outcome: later ? 'unsupported-for-now' : 'failed', code, message };
  }
  const result: Survey = JSON.parse(run.stdout);
  if (result.colorCast && Math.hypot(...result.colorCast) > MAX_CAST) {
    return { outcome: 'color-cast', code: 'COLOR_CAST', survey: result };
  }
  return { outcome: 'ok', survey: result };
}

const results: Result[] = [];
for (const sample of samples) {
  const { camera, url } = sample;
  let result: Result;
  try {
    result = { camera, url, ...survey(await fetchSample(sample)) };
  } catch (thrown) {
    const [code, message] = Array.isArray(thrown) ? thrown : ['INTERNAL', String(thrown)];
    result = { camera, url, outcome: 'download-failed', code, message };
  }
  results.push(result);
  console.log(`${result.outcome} ${camera} ${result.code ?? ''}`);
}

const names: Record<Result['outcome'], string> = {
  ok: '正常',
  'color-cast': '色偏',
  'unsupported-for-now': '這個階段不支援',
  failed: '失敗',
  'download-failed': '沒有取得檔案',
};
const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
const rows = results.map(({ camera, outcome, code, message, survey }) => {
  const balance = survey?.whiteBalance;
  const cast = survey?.colorCast?.map((v) => v.toFixed(1)).join(', ');
  return [
    camera,
    names[outcome],
    survey ? `${survey.width} × ${survey.height}` : '',
    balance ? `${balance.source} (${balance.neutral.map((v) => v.toFixed(3)).join(', ')})` : '',
    survey ? (cast ?? '沒有內嵌圖') : '',
    [code, message, ...(survey?.warnings ?? [])].filter(Boolean).join('：'),
  ];
});
const attention = results.filter(({ outcome }) => outcome === 'failed' || outcome === 'color-cast');
const markdown = `# 公開 RAW 樣本報告

色偏是跟內嵌 JPEG 比較的平均差異，依序是 Lab 的 a（綠到紅）和 b（藍到黃），距離超過 ${MAX_CAST} 會標出來。

| 相機 | 結果 | 尺寸 | 白平衡（中性色） | 色偏 | 說明 |
|---|---|---|---|---|---|
${rows.map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n')}

## 需要另外處理的相機

${attention.map(({ camera, code }) => `- ${camera}：${code}`).join('\n') || '沒有。'}
`;
writeFileSync(path.join(values.out, 'report.json'), JSON.stringify(results, null, 2));
writeFileSync(path.join(values.out, 'report.md'), markdown);
console.log(`Report: ${path.join(values.out, 'report.md')}`);
process.exit(results.some(({ outcome }) => outcome === 'download-failed') ? 1 : 0);
