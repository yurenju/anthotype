import type { FileEdits } from '../../../shared/edits.ts';
import type { FileDetails, FileKind, Flag, Photo, Stars } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { IS_EDITED, PHOTOS_WITH_EDITS } from './changes.ts';
import { failure } from './failure.ts';
import { isId } from './validate.ts';

interface PhotoRow {
  taken_at: number;
  taken_by_camera: 0 | 1;
  utc_offset: number | null;
  ratio: number | null;
  thumbnail: string | null;
  original_thumbnail: string | null;
  preview: string | null;
  original_preview: string | null;
  flag: Flag;
  stars: Stars;
  /** 1: `ratio` and the images show the edits. */
  edited: 0 | 1;
  file: string | null;
  revision: number | null;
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
  own_preview: string | null;
  /** Null without steps, and 0 while the first ones arrive. */
  revision: number | null;
  current: number;
  edited_at: number;
  /** 1: the images show the edits. */
  edited: 0 | 1;
  edited_thumbnail: string;
  edited_preview: string;
  edited_ratio: number;
  edited_color: number;
}

const editsOf = (file: FileRow): FileEdits | null =>
  file.revision
    ? {
        revision: file.revision,
        current: file.current,
        editedAt: file.edited_at,
        look: file.edited
          ? {
              thumbnail: file.edited_thumbnail,
              preview: file.edited_preview,
              ratio: file.edited_ratio / 1000,
              color: file.edited_color,
            }
          : null,
      }
    : null;

/** Everything about one photo. */
export async function tryReadPhoto(DB: D1Database, id: string): Promise<Result<Photo>> {
  const missing = failure('NOT_FOUND', 'There is no such photo.');
  if (!isId(id)) return missing;
  const [photos, files] = await DB.batch([
    DB.prepare(
      `SELECT taken_at, taken_by_camera, utc_offset, flag, stars, file, revision, current,
              ${IS_EDITED} AS edited,
              iif(${IS_EDITED}, edited_ratio, ratio) AS ratio,
              iif(${IS_EDITED}, edited_thumbnail, thumbnail) AS thumbnail,
              thumbnail AS original_thumbnail,
              iif(${IS_EDITED}, edited_preview, preview) AS preview,
              preview AS original_preview
       FROM ${PHOTOS_WITH_EDITS}
       WHERE id = ? AND deleted = 0 AND erase_at IS NULL`,
    ).bind(id),
    DB.prepare(
      `SELECT hash, name, size, modified_at, kind, displayable, captured_at, utc_offset, details,
              stored_at, own_preview, revision, current, edited_at, ${IS_EDITED} AS edited,
              edited_thumbnail, edited_preview, edited_ratio, edited_color
       FROM files LEFT JOIN edits ON edits.file = files.hash
       WHERE files.photo_id = ? ORDER BY name, hash`,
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
    originalThumbnail: photo.original_thumbnail,
    preview: photo.preview,
    originalPreview: photo.original_preview,
    flag: photo.flag,
    stars: photo.stars,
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
      edits: editsOf(file),
      preview: file.own_preview,
    })),
    edits:
      photo.file && photo.revision
        ? {
            file: photo.file,
            revision: photo.revision,
            current: photo.current,
            isShown: photo.edited === 1,
          }
        : null,
  });
}
