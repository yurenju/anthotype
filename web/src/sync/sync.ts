// The sync of this page. It loads after the first screen of the library.
import { surroundings } from './surroundings.ts';
import { Syncer } from './syncer.ts';

export const syncer = new Syncer(surroundings);
