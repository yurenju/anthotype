// The service worker. offline-build.ts builds it as one file that starts with
// the list of the files.
import { OfflineFiles, type Message, type Version } from './files.ts';

declare const __VERSION__: Version;

// TypeScript cannot use the types of a page and of a worker together.
interface WaitingEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface WorkerEvents {
  install: WaitingEvent;
  activate: WaitingEvent;
  message: WaitingEvent & MessageEvent<Message>;
  fetch: WaitingEvent & { request: Request; respondWith(answer: Promise<Response>): void };
}
interface WorkerScope {
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: {
      type: 'window';
      includeUncontrolled?: boolean;
    }): Promise<{ id: string; url: string }[]>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener<K extends keyof WorkerEvents>(
    type: K,
    listener: (event: WorkerEvents[K]) => void,
  ): void;
}
const scope = self as unknown as WorkerScope;

const files = new OfflineFiles(__VERSION__, {
  address: location.href,
  scope: scope.registration.scope,
  caches,
  fetch: (address, options) => fetch(address, options),
  listPages: async () => {
    const { clients } = scope;
    const mine = new Set((await clients.matchAll({ type: 'window' })).map(({ id }) => id));
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    return all.map(({ id, url }) => ({ address: url, isMine: mine.has(id) }));
  },
  // Only the active worker may.
  claimPages: () => scope.clients.claim().catch((thrown) => console.warn(thrown)),
  skipWaiting: () => scope.skipWaiting(),
  now: () => Date.now(),
});

scope.addEventListener('install', (event) => event.waitUntil(files.store()));
scope.addEventListener('activate', (event) => event.waitUntil(files.start()));
scope.addEventListener('fetch', (event) => {
  const answer = files.answer(event.request);
  if (answer) event.respondWith(answer);
});
scope.addEventListener('message', (event) => {
  const answer = files.reply(event.data);
  event.waitUntil(answer.then((isDone) => event.ports[0]?.postMessage(isDone)));
});
