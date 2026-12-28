-- How a photo looks after its edits. The library shows this instead of what is
-- in `photos`, which stays as it is and comes back when the edits are undone.

-- The id of the step that the pictures show. A device sends new ones after the
-- steps, so it may be another one than the current step for a while. With a
-- step, but without pictures: this step looks like the original.
ALTER TABLE edits ADD COLUMN pictured TEXT;
-- As in `photos`.
ALTER TABLE edits ADD COLUMN edited_thumbnail TEXT;
ALTER TABLE edits ADD COLUMN edited_preview TEXT;
ALTER TABLE edits ADD COLUMN edited_ratio INTEGER;
ALTER TABLE edits ADD COLUMN edited_color INTEGER;
