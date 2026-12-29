import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionForKey } from './photo-keys.ts';

const nothing = { repeat: false, isTyping: false, isInTrash: false, panel: null };
const KEYS = ['Escape', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace', 'x', '3'];
const all = (now: Partial<Parameters<typeof actionForKey>[1]>) =>
  KEYS.map((key) => actionForKey(key, { ...nothing, ...now }));

test('the keys of an open photo', () => {
  const usual = ['close', 'previous', 'next', 'delete', 'delete', 'mark', 'mark'];
  assert.deepEqual(all({}), usual);
  assert.deepEqual(all({ panel: 'info' }), usual);
});

test('someone who types a name neither switches the photo nor says something about it', () => {
  assert.deepEqual(all({ isTyping: true, panel: 'albums' }), ['close', ...Array(6).fill(null)]);
});

test('next to the list of albums, a key says nothing about the photo', () => {
  const only = ['close', 'previous', 'next', null, null, null, null];
  assert.deepEqual(all({ panel: 'albums' }), only);
  // In the trash, and while a key is held down, it is the same.
  assert.deepEqual(all({ isInTrash: true }), only);
  assert.deepEqual(all({ repeat: true }), only);
});

test('while someone edits, all keys belong to the editor', () => {
  assert.deepEqual(all({ panel: 'edit' }), Array(7).fill(null));
});
