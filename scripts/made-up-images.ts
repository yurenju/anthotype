// Draws landscapes that look enough like photos to judge the library, and that
// are as large as real thumbnails. Chromium draws them, because it can write WebP.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { RATIOS } from '../shared/testing/fake-library.ts';
import { chromiumOptions } from './chromium.ts';
import { root } from './tools.ts';

export interface MadeUpImage {
  /** In thousandths, one of `RATIOS`. */
  ratio: number;
  /** 0xRRGGBB, the average. */
  color: number;
  /** WebP. */
  content: Buffer;
  /** The same landscape for the large view. */
  preview: Buffer;
}
interface Drawing {
  ratio: number;
  color: number;
  base64: string;
}
interface Wanted {
  ratio: number;
  variant: number;
  /** 1 is a thumbnail. Everything in the picture grows with it. */
  scale: number;
  /** In bytes, for thumbnails. */
  size: number;
}

/** Of each shape. */
const VARIANTS = 6;
/** What thumbnails of real photos had on average, in bytes. */
const SIZE = 14_000;
/** Raise it when the drawings change, or the old ones are used again. */
const VERSION = 1;
/** From the long edge of a thumbnail, 400, to the one of a preview, 2560. */
const PREVIEW_SCALE = 6.4;

/** Runs in the browser, so it cannot use anything from outside. */
async function draw({ ratio, variant, scale, size }: Wanted) {
  const long = 400;
  const width = Math.round(ratio >= 1 ? long : long * ratio);
  const height = Math.round(ratio >= 1 ? long / ratio : long);
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('no canvas');
  context.scale(scale, scale);
  let state = variant * 7919 + Math.round(ratio * 1000);
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const scenes = [
    { sky: ['#31486f', '#e8a36b'], hills: ['#5a5670', '#3a3548', '#17151f'], water: true },
    { sky: ['#5f93c9', '#dbe8f0'], hills: ['#8fa6b8', '#5c7a52', '#34502c'], water: false },
    { sky: ['#8f9aa3', '#d9dcdc'], hills: ['#9aa5a8', '#66767a', '#3b474a'], water: true },
    { sky: ['#1a1f3a', '#c4596a'], hills: ['#43324f', '#271f36', '#0d0b14'], water: true },
    { sky: ['#a9c6da', '#f4ead2'], hills: ['#c9b48c', '#a07c4c', '#5e4527'], water: false },
    { sky: ['#4f7f8f', '#cfe3d6'], hills: ['#5f8f78', '#2f6147', '#143524'], water: true },
  ];
  const { sky, hills, water } = scenes[variant % scenes.length] as (typeof scenes)[0];
  const horizon = height * (0.45 + random() * 0.2);
  const light = context.createLinearGradient(0, 0, 0, horizon);
  light.addColorStop(0, sky[0] as string);
  light.addColorStop(1, sky[1] as string);
  context.fillStyle = light;
  context.fillRect(0, 0, width, height);
  const sun = context.createRadialGradient(
    ...([width * random(), horizon * 0.8, 0] as const),
    ...([width * 0.5, horizon * 0.8, long * 0.6] as const),
  );
  sun.addColorStop(0, 'rgb(255 244 214 / 80%)');
  sun.addColorStop(1, 'rgb(255 244 214 / 0%)');
  context.fillStyle = sun;
  context.fillRect(0, 0, width, horizon);
  for (let cloud = 0; cloud < 90; cloud++) {
    const y = random() * horizon * 0.8;
    context.fillStyle = `rgb(255 255 255 / ${random() * 9}%)`;
    context.beginPath();
    const length = 20 + random() * 70;
    context.ellipse(random() * width, y, length, 2 + random() * 7, 0, 0, 7);
    context.fill();
  }
  for (const [i, color] of hills.entries()) {
    const base = horizon + ((height - horizon) * i) / hills.length;
    const rough = [0.16, 0.1, 0.07][i] as number;
    const waves = [1, 2, 4, 9, 21].map((n) => [n, random() * 7, 1 / n] as const);
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(0, height);
    for (let x = 0; x <= width + 2; x += 2) {
      const wave = waves.reduce((sum, [n, at, size]) => {
        return sum + Math.sin((x / long) * n * 5 + at) * size;
      }, 0);
      context.lineTo(x, base - (wave + 0.6) * rough * height);
    }
    context.lineTo(width + 2, height);
    context.fill();
    // Bushes and rocks.
    for (let spot = 0; spot < 260 * i; spot++) {
      const y = base + random() ** 2 * (height - base);
      context.fillStyle = `rgb(${random() < 0.5 ? '0 0 0' : '255 240 210'} / ${random() * 22}%)`;
      context.fillRect(random() * width, y, 1 + random() * 6, 1 + random() * 3);
    }
  }
  if (water) {
    const shore = height * 0.78;
    context.save();
    context.globalAlpha = 0.75;
    context.translate(0, shore * 2);
    context.scale(1, -1);
    const mirrored = [0, shore - (height - shore), width, height - shore] as const;
    const [left, top, across, down] = mirrored;
    // The source is in pixels of the canvas.
    context.drawImage(
      canvas,
      ...([left * scale, top * scale, across * scale, down * scale] as const),
      ...mirrored,
    );
    context.restore();
    for (let wave = 0; wave < 160; wave++) {
      context.fillStyle = `rgb(255 255 255 / ${random() * 12}%)`;
      context.fillRect(
        random() * width,
        shore + random() * (height - shore),
        10 + random() * 40,
        1,
      );
    }
  }
  const encode = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let at = 0; at < bytes.length; at += 8192) {
      binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    }
    return btoa(binary);
  };
  if (scale > 1) {
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.7 });
    return { color: 0, base64: await encode(blob) };
  }
  const pixels = context.getImageData(0, 0, width, height);
  const { data } = pixels;
  const sums = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const grain = (random() - 0.5) * 14;
    for (let channel = 0; channel < 3; channel++) {
      data[i + channel] = (data[i + channel] as number) + grain;
      (sums[channel] as number) += data[i + channel] as number;
    }
  }
  context.putImageData(pixels, 0, 0);
  const color = sums.reduce((all, sum) => all * 256 + Math.round(sum / (width * height)), 0);

  // The quality that gives about the wanted size.
  let best: Blob | null = null;
  let [low, high] = [0.05, 0.98];
  for (let step = 0; step < 7; step++) {
    const quality = (low + high) / 2;
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
    if (!best || Math.abs(blob.size - size) < Math.abs(best.size - size)) best = blob;
    if (blob.size > size) high = quality;
    else low = quality;
  }
  return { color, base64: await encode(best as Blob) };
}

async function drawAll(scale: number): Promise<Drawing[]> {
  const browser = await chromium.launch(chromiumOptions());
  const page = await browser.newPage();
  const drawings: Drawing[] = [];
  for (const ratio of RATIOS) {
    for (let variant = 0; variant < VARIANTS; variant++) {
      // Photos are not all equally detailed.
      const size = SIZE * (0.6 + (0.8 * variant) / (VARIANTS - 1));
      const wanted: Wanted = { ratio: ratio / 1000, variant, scale, size };
      drawings.push({ ratio, ...(await page.evaluate(draw, wanted)) });
    }
  }
  await browser.close();
  return drawings;
}

/** Drawing them takes a while, so they are kept in `out`. */
async function readOrDraw(name: string, scale: number): Promise<Drawing[]> {
  const file = path.join(root, `out/${name}-${VERSION}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const drawings = await drawAll(scale);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(drawings));
  return drawings;
}

/** Always the same ones. */
export async function makeImages(): Promise<MadeUpImage[]> {
  const thumbnails = await readOrDraw('made-up-images', 1);
  const previews = await readOrDraw('made-up-previews', PREVIEW_SCALE);
  return thumbnails.map(({ ratio, color, base64 }, i) => ({
    ratio,
    color,
    content: Buffer.from(base64, 'base64'),
    preview: Buffer.from(previews[i]?.base64 ?? '', 'base64'),
  }));
}
