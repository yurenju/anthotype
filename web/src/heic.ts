// The decoder for HEIC is not part of the page. It is downloaded for the first
// HEIC, and then it stays on this device, so that the next one also opens without
// a network. The edit page and the library share it.

/** Not every browser has caches everywhere, such as in private windows. */
export interface HeicSurroundings {
  caches: Pick<CacheStorage, 'open'>;
  fetch: (address: string) => Promise<Response>;
}

/** Some servers say that a file depends on headers. The names are enough. */
const ANY_HEADERS = { ignoreVary: true };
/** The library may already be new while the edit page still is the version before. */
const VERSIONS = 2;

/** Another copy of this page on the same host has its own. */
export const heicCacheName = (address: string): string =>
  `anthotype-heic ${new URL('.', address).href}`;

/**
 * By the content, because a HEIC can have any name, like in `Format::of` of
 * crates/photo/src/format.rs.
 */
export async function isHeic(file: Blob): Promise<boolean> {
  const start = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  const text = (at: number) => String.fromCharCode(...start.subarray(at, at + 4));
  if (text(4) !== 'ftyp') return false;
  const brand = text(8);
  if (/^he(ic|ix|im|is|vc|vx)$/.test(brand)) return true;
  // The general form, which AVIF also has. The other brands tell.
  if (brand !== 'mif1' && brand !== 'msf1') return false;
  const end = Math.min(start.length, new DataView(start.buffer).getUint32(0));
  for (let at = 16; at + 4 <= end; at += 4) if (/^avi[fs]$/.test(text(at))) return false;
  return true;
}

/** Throws when it is not on this device and cannot be downloaded. */
export async function loadHeicDecoder(
  address: string,
  { caches, fetch }: HeicSurroundings,
): Promise<WebAssembly.Module> {
  const cache = await caches.open(heicCacheName(address)).catch(() => null);
  const kept = await cache?.match(address, ANY_HEADERS);
  if (kept) return WebAssembly.compile(await kept.arrayBuffer());
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address} answered with ${response.status}`);
  const copy = response.clone();
  // Some servers answer with a page when a file is gone, which must not stay.
  const decoder = await WebAssembly.compile(await response.arrayBuffer());
  if (!cache) return decoder;
  try {
    const old = (await cache.keys()).slice(0, 1 - VERSIONS);
    await Promise.all(old.map((request) => cache.delete(request)));
    await cache.put(address, copy);
  } catch (thrown) {
    // This photo opens anyway.
    console.warn(thrown);
  }
  return decoder;
}
