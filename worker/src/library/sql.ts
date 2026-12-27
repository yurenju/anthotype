// Statements that add many rows at once. Their one parameter is a JSON list of
// rows, because D1 only allows 100 parameters.

export interface NewPhotoRow {
  id: string;
  change: number;
  name: string;
  shot: string;
  takenAt: number;
  takenByCamera: boolean;
  utcOffset: number | null;
  displayable: boolean;
  waiting: number;
  ratio: number | null;
  color?: number | null;
  thumbnail?: string | null;
  preview?: string | null;
}

// `->>` turns true into 1.
export const INSERT_PHOTOS = `
  INSERT INTO photos (id, change, name, shot, taken_at, taken_by_camera, utc_offset,
                      displayable, waiting, ratio, color, thumbnail, preview)
  SELECT value ->> 'id', value ->> 'change', value ->> 'name', value ->> 'shot',
         value ->> 'takenAt', value ->> 'takenByCamera', value ->> 'utcOffset',
         value ->> 'displayable', value ->> 'waiting', value ->> 'ratio', value ->> 'color',
         value ->> 'thumbnail', value ->> 'preview'
  FROM json_each(?)`;

export interface NewFileRow {
  hash: string;
  photoId: string;
  name: string;
  size: number;
  modifiedAt: number;
  importId: string;
  kind: string;
  displayable: boolean;
  capturedAt: number | null;
  utcOffset: number | null;
  details: object;
  storedAt?: number | null;
}

export const INSERT_FILES = `
  INSERT INTO files (hash, photo_id, name, size, modified_at, import_id, kind, displayable,
                     captured_at, utc_offset, details, stored_at)
  SELECT value ->> 'hash', value ->> 'photoId', value ->> 'name', value ->> 'size',
         value ->> 'modifiedAt', value ->> 'importId', value ->> 'kind', value ->> 'displayable',
         value ->> 'capturedAt', value ->> 'utcOffset', value -> 'details', value ->> 'storedAt'
  FROM json_each(?)`;

/** Takes a list of `[month, difference]`. Everything that adds, removes or moves photos needs it. */
export const COUNT_MONTHS = `
  INSERT INTO months (month, photos)
  SELECT value ->> 0, value ->> 1 FROM json_each(?) WHERE true
  ON CONFLICT (month) DO UPDATE SET photos = photos + excluded.photos`;

/** For an empty library that did not come through `add.ts`, such as made-up test data. */
export const SET_LAST_CHANGE = 'INSERT INTO library (id, last_change) VALUES (1, ?)';
