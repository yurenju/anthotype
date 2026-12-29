import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed } from '../../../shared/result.ts';

export const failure = (code: ErrorCode, message: string) =>
  failed(new AppError({ code, stage: 'library', message }));
export const invalid = (message: string) => failure('REQUEST_INVALID', message);

export const unknownFile = () => failure('FILE_UNKNOWN', 'The library does not have this file.');
/** Which is something else than a photo that nobody has announced. */
export const erased = () => failure('PHOTO_ERASED', 'Someone has deleted this photo for good.');
