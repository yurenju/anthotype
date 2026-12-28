// This browser on this device.
import { type Author, readAuthor } from './author.ts';

export const me: Author = readAuthor(
  {
    // Already the access to it throws where storage is forbidden.
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
  },
  matchMedia('(pointer: coarse)').matches,
);
