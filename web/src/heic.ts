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

/** The answer of the server for the cache, and the program in it. */
export async function downloadHeicDecoder(
  address: string,
  fetch: HeicSurroundings['fetch'],
): Promise<{ program: ArrayBuffer; answer: Response }> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address} answered with ${response.status}`);
  const answer = response.clone();
  const program = await response.arrayBuffer();
  // Some servers answer with a page when a file is gone, which must not stay.
  if (!WebAssembly.validate(program)) throw new Error(`${address} is not a program`);
  return { program, answer };
}

/** Null when it is not there, or cannot be used. */
async function readKept(cache: Cache, address: string): Promise<WebAssembly.Module | null> {
  try {
    const kept = await cache.match(address, ANY_HEADERS);
    return kept ? await WebAssembly.compile(await kept.arrayBuffer()) : null;
  } catch (thrown) {
    console.warn(thrown);
    return null;
  }
}

/** Throws when it is not on this device and cannot be downloaded. */
export async function loadHeicDecoder(
  address: string,
  { caches, fetch }: HeicSurroundings,
): Promise<WebAssembly.Module> {
  const cache = await caches.open(heicCacheName(address)).catch(() => null);
  const kept = cache && (await readKept(cache, address));
  if (kept) return kept;
  const { program, answer } = await downloadHeicDecoder(address, fetch);
  const decoder = await WebAssembly.compile(program);
  if (!cache) return decoder;
  try {
    // Another tab may have stored the same one in the meantime.
    const others = (await cache.keys()).filter(({ url }) => url !== address);
    await Promise.all(others.slice(0, 1 - VERSIONS).map((request) => cache.delete(request)));
    await cache.put(address, answer);
  } catch (thrown) {
    // This photo opens anyway.
    console.warn(thrown);
  }
  return decoder;
}
