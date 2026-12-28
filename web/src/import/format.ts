// What a chosen file is, by its name. Browsers do not know the types of RAW
// files, and reading every file to find out would take too long.
import type { FileKind } from '../../../shared/library.ts';
import { nameOf } from '../../../shared/photos.ts';

export type Sorted =
  | { is: 'photo'; kind: FileKind; displayable: boolean; label: string }
  | { is: 'video' }
  /** Not a photo, such as the settings of another app. */
  | { is: 'unknown'; extension: string }
  /** Nobody knows that these are there. */
  | { is: 'system' };

const words = (text: string) => new Set(text.split(' '));
const JPEG = words('jpg jpeg jpe jfif');
const TIFF = words('tif tiff');
const RAW = words(
  '3fr ari arw bay cap cr2 cr3 crw dcr dcs dng erf fff gpr iiq k25 kdc mef mos mrw nef nrw orf ori pef ptx raf raw rw2 rwl sr2 srf srw x3f',
);
/** Browsers draw them, and our own decoder the HEIC. */
const COMMON = words('png webp gif avif bmp heic heif hif');
/** Backed up, but this app cannot draw them. */
const UNDRAWABLE = words('jxl jp2 psd psb');
const VIDEO = words('mp4 mov m4v avi mts m2ts mpg mpeg mkv webm 3gp 3g2 wmv insv lrv crm braw mxf');

const SYSTEM_NAME =
  /^(thumbs\.db|desktop\.ini|ehthumbs\.db|icon\r|indexervolumeguid|wpsettings\.dat)$/i;
const SYSTEM_FOLDER = /^(\..+|\$recycle\.bin|system volume information|@eadir|__macosx)$/i;

/** `path` has the folders if there are any. */
export function sortFile(path: string): Sorted {
  const folders = path.split('/').slice(0, -1);
  const name = nameOf(path);
  // Also what macOS leaves on every card, `._IMG_1.JPG`, and what Android is
  // still writing or has thrown away.
  if (name.startsWith('.') || SYSTEM_NAME.test(name)) return { is: 'system' };
  if (folders.some((folder) => SYSTEM_FOLDER.test(folder))) return { is: 'system' };
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const photo = (kind: FileKind, displayable: boolean, label = extension.toUpperCase()) =>
    ({ is: 'photo', kind, displayable, label }) as const;
  if (JPEG.has(extension)) return photo('jpeg', true, 'JPG');
  if (TIFF.has(extension)) return photo('tiff', true, 'TIFF');
  if (RAW.has(extension)) return photo('raw', true, 'RAW');
  if (COMMON.has(extension)) return photo('other', true);
  if (UNDRAWABLE.has(extension)) return photo('other', false);
  if (VIDEO.has(extension)) return { is: 'video' };
  return { is: 'unknown', extension };
}
