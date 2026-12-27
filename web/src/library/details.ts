// What a camera has written into a file, as text. Everything may be missing.
import type { FileDetails } from '../../../shared/library.ts';

/** Keeps a number and its unit in one line. */
const NBSP = '\u00a0';

const round = (value: number, digits: number) => Number(value.toFixed(digits));

function describeExposureTime(seconds: number): string {
  // Cameras also write 0.3" and longer without a fraction.
  if (seconds < 0.29) return `1/${Math.round(1 / seconds)}${NBSP}秒`;
  return `${round(seconds, 1)}${NBSP}秒`;
}

function describeFocalLength(real = 0, on35mm = 0): string | null {
  const full = Math.round(on35mm);
  if (!real) return full ? `等效 ${full}${NBSP}mm` : null;
  const text = `${round(real, 1)}${NBSP}mm`;
  return full && full !== Math.round(real) ? `${text}（等效 ${full}${NBSP}mm）` : text;
}

/** Null when there is nothing to say. Zero means that the camera did not know it. */
export function describeExposure(details: FileDetails): string | null {
  const { exposureTime, aperture, iso, focalLength, focalLength35 } = details;
  return (
    [
      exposureTime && describeExposureTime(exposureTime),
      aperture && `f/${round(aperture, aperture < 1 ? 2 : 1)}`,
      iso && `ISO${NBSP}${iso.toLocaleString('en-US')}`,
      describeFocalLength(focalLength, focalLength35),
    ]
      .filter(Boolean)
      .join(' · ') || null
  );
}

const COMPANY = / (corporation|imaging|digital solutions|camera|co\.?,|company|inc|ltd)\b.*$/i;

/** Many models start with the maker, and many makers end with what kind of company they are. */
export function describeCamera({ make = '', model = '' }: FileDetails): string | null {
  const maker = make.trim().replace(COMPANY, '');
  const name = model.trim();
  const isInside = name.toLowerCase().startsWith(maker.toLowerCase());
  return (isInside ? name : `${maker} ${name}`).trim() || null;
}

export function describeBytes(bytes: number): string {
  const kilobytes = Math.max(1, Math.round(bytes / 1e3));
  if (kilobytes < 1000) return `${kilobytes} KB`;
  const [value, unit] = bytes < 999.5e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
  return `${value < 9.95 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

const SHORT: Record<string, string> = { JPEG: 'JPG', TIF: 'TIFF' };

/** Such as DNG. That says more than `kind` to someone who has two files. */
export function describeFormat(name: string): string {
  const end = name.match(/\.([^.]+)$/)?.[1]?.toUpperCase();
  return end ? (SHORT[end] ?? end) : '檔案';
}

/** The first file that says something counts. */
export function mergeDetails(all: readonly FileDetails[]): FileDetails {
  const entries = all.toReversed().flatMap((details) => Object.entries(details));
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}
