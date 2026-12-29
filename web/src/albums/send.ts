// Sends what was done about albums on this page. It loads after the first screen.
import { library } from '../library/library.ts';
import { OutboxSender } from '../outbox/sender.ts';
import { createLead } from '../sync/lead.ts';
import { surroundings } from '../sync/surroundings.ts';
import { TO_ALBUMS } from './own.ts';
import { albumOutbox } from './this-page.ts';

const { send, begin, clock, onReturn, onHide } = surroundings;

export const sender = new OutboxSender({
  ...{ target: TO_ALBUMS, outbox: albumOutbox, library, send, begin, clock, onReturn, onHide },
  lead: (work, onLost) => createLead(navigator.locks, 'anthotype-album-outbox', work, onLost),
});
