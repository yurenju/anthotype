// Makes the picture of a file that nobody has looked at yet, such as the RAW of
// a photo that was imported with its JPG. It takes the original, the decoder and
// the engine, like the pictures of the import.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { DevicePhotos } from '../device/photos.ts';
import type { Begin } from '../diagnostics/operation.ts';
import type { Images, ImagesRequest } from '../import/images.worker.ts';
import type { ShownFile } from './files.ts';
import { Originals, type OriginalSurroundings, type Report } from './originals.ts';

export interface DevelopSurroundings extends OriginalSurroundings {
  device: Pick<DevicePhotos, 'isHere' | 'keep' | 'readOriginal'>;
  tryMakeImages: (request: ImagesRequest) => Promise<Result<Images>>;
  /** For the diagnostic records. */
  begin: Begin;
}

const NOT_HERE = new AppError({
  ...{ code: 'DEVICE_FILE_MISSING', stage: 'develop', message: 'nobody has asked to download it' },
});
const CANCELLED = new AppError({ code: 'INTERNAL', stage: 'develop', message: 'cancelled' });

export class Developer {
  readonly #around: DevelopSurroundings;
  readonly #originals: Originals;

  constructor(around: DevelopSurroundings) {
    this.#around = around;
    this.#originals = new Originals(around);
  }

  /** Nobody reads the result once `controller` has ended it. */
  async tryDevelop(
    photo: string,
    file: ShownFile,
    report: Report,
    controller: AbortController,
    /** Otherwise, it fails when the original is not here. */
    mayDownload = true,
  ): Promise<Result<Blob>> {
    const { hash, size: bytes } = file;
    if (!mayDownload && !(await this.#around.device.isHere(hash))) return failed(NOT_HERE);
    const operation = this.#around.begin('images', { hash, bytes });
    const recorded = { operation, amounts: {} };
    const made = await this.#tryDevelop(photo, file, report, controller, recorded);
    if (controller.signal.aborted) operation.end('cancelled', recorded.amounts);
    else if (made.ok) operation.end('done', recorded.amounts);
    else operation.fail(made.error, recorded.amounts);
    return made;
  }

  async #tryDevelop(
    photo: string,
    file: ShownFile,
    report: Report,
    controller: AbortController,
    recorded: Parameters<Originals['tryBring']>[4],
  ): Promise<Result<Blob>> {
    const { device, tryMakeImages } = this.#around;
    const { hash, kind } = file;
    let original: File | null = null;
    let isDownloaded = false;
    if (await device.isHere(hash)) {
      const read = await device.readOriginal(hash);
      if (!read.ok) return read;
      original = read.value;
    } else {
      const wanted = { photo, hash, controller };
      const nothing = Promise.resolve(ok(null));
      const found = await this.#originals.tryBring(wanted, file, nothing, report, recorded);
      if (!found.ok) return found;
      ({ file: original, isDownloaded } = found.value);
    }
    if (!original || controller.signal.aborted) return failed(CANCELLED);
    recorded.operation.step('decode');
    const making = tryMakeImages({ kind, file: original });
    if (isDownloaded) {
      const photoKind = making.then((images) => (images.ok ? images.value.photoKind : null));
      // The cloud keeps the first picture, so it must not be one of something else.
      const kept = await device.keep(hash, original, photoKind, controller.signal);
      if (!kept.ok) return kept;
      if (controller.signal.aborted) return failed(CANCELLED);
    }
    const images = await making;
    return images.ok ? ok(images.value.preview) : images;
  }
}
