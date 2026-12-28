import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesOf, groupPhotos, sortPhotos } from './list.ts';
import type { DevicePhoto } from './records.ts';

const edited = (id: string, ...time: [day: number, hour: number, minute?: number]): DevicePhoto => {
  const [day, hour, minute = 0] = time;
  const editedAt = new Date(2027, 2, day, hour, minute).getTime();
  return {
    id,
    name: id,
    size: 10,
    file: id,
    addedAt: 0,
    editedAt,
    picturedAt: 0,
    ratio: 1,
    owner: '',
  };
};

test('photos are in groups by the calendar, the last edited one first', () => {
  const photos = [
    edited('last night', 14, 23, 59),
    edited('long ago', 1, 12),
    edited('midnight', 15, 0),
    edited('now', 15, 9),
    edited('yesterday', 14, 0),
    edited('the evening before', 13, 23, 59),
  ];
  const groups = groupPhotos(sortPhotos(photos), new Date(2027, 2, 15, 9, 1).getTime());
  assert.deepEqual(
    groups.map(({ title, photos }) => [title, ...photos.map(({ id }) => id)]),
    [
      ['今天', 'now', 'midnight'],
      ['昨天', 'last night', 'yesterday'],
      ['更早', 'the evening before', 'long ago'],
    ],
  );
  assert.equal(bytesOf(photos), 60);
});

test('a group without photos is not there', () => {
  const now = new Date(2027, 2, 15, 9).getTime();
  assert.deepEqual(groupPhotos([], now), []);
  assert.deepEqual(
    groupPhotos([edited('old', 2, 1)], now).map(({ title }) => title),
    ['更早'],
  );
});
