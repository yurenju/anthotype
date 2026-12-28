import type { FileDetails, FileKind, Photo } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { failure } from './failure.ts';
import { isId } from './validate.ts';

interface PhotoRow {
  taken_at: number;
  taken_by_camera: 0 | 1;
  utc_offset: number | null;
  ratio: number | null;
  thumbnail: string | null;
  preview: string | null;
  file: string | null;
  revision: number;
  current: number;
}
interface FileRow {
  hash: string;
  name: string;
  size: number;
  modified_at: number;
  kind: FileKind;
  displayable: 0 | 1;
  captured_at: number | null;
  utc_offset: number | null;
  details: string;
  stored_at: number | null;
}

/** Everything about one photo. */
export async function tryReadPhoto(DB: D1Database, id: string): Promise<Result<Photo>> {
  const missing = failure('NOT_FOUND', 'There is no such photo.');
  if (!isId(id)) return missing;
  const [photos, files] = await DB.batch([
    DB.prepare(
      `SELECT taken_at, taken_by_camera, utc_offset, ratio, thumbnail, preview,
              file, revision, current
       FROM photos LEFT JOIN edits ON photo_id = id AND revision > 0
       WHERE id = ? AND deleted = 0`,
    ).bind(id),
    DB.prepare(
      `SELECT hash, name, size, modified_at, kind, displayable, captured_at, utc_offset, details,
              stored_at
       FROM files WHERE photo_id = ? ORDER BY name, hash`,
    ).bind(id),
  ]);
  const photo = photos?.results[0] as PhotoRow | undefined;
  if (!photo) return missing;
  return ok({
    id,
    takenAt: photo.taken_at,
    takenByCamera: photo.taken_by_camera === 1,
    utcOffset: photo.utc_offset,
    ratio: photo.ratio && photo.ratio / 1000,
    thumbnail: photo.thumbnail,
    preview: photo.preview,
    files: ((files?.results ?? []) as FileRow[]).map((file) => ({
      hash: file.hash,
      name: file.name,
      size: file.size,
      modifiedAt: file.modified_at,
      kind: file.kind,
      displayable: file.displayable === 1,
      capturedAt: file.captured_at,
      utcOffset: file.utc_offset,
      details: JSON.parse(file.details) as FileDetails,
      stored: file.stored_at !== null,
    })),
    edits: photo.file
      ? { file: photo.file, revision: photo.revision, current: photo.current }
      : null,
  });
}
