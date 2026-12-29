-- How each file looks without any edits. An import makes only one preview for a
-- photo, which is in `photos.preview`. The one of another file comes later, when
-- someone wants to see it.
--
-- The name of the image, as in `photos`. The import says which file its preview
-- belongs to since this version. For older photos, it stays NULL, and devices
-- find out what it has to be, if that is possible, see
-- web/src/library/file-pictures.ts. The Worker from before
-- reads `preview` from both tables together, so this has another name.
ALTER TABLE files ADD COLUMN own_preview TEXT;
