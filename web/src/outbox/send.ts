// Sends the outbox of this page. It loads after the first screen of the library.
import { library } from '../library/library.ts';
import { createLead } from '../sync/lead.ts';
import { surroundings } from '../sync/surroundings.ts';
import { OutboxSender, TO_PHOTOS } from './sender.ts';
import { outbox } from './this-page.ts';

const { send, begin, clock, onReturn, onHide } = surroundings;

export const sender = new OutboxSender({
  target: TO_PHOTOS,
  ...{ outbox, library, send, begin, clock, onReturn, onHide },
  lead: (work, onLost) => createLead(navigator.locks, 'anthotype-outbox', work, onLost),
});
