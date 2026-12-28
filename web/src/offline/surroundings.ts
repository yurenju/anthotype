// What `Offline` needs from the browser. No decisions here, because unit tests
// replace all of it.
import { clock } from '../page.ts';
import type { Message } from './files.ts';
import type { OfflineSurroundings, OfflineWorker, OfflineWorkers } from './offline.ts';
import { OLD_PAGE } from './old-page.ts';

/** Only Chromium has it, so TypeScript does not know it. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}

/** Where offline-build.ts puts the worker, next to the page. */
const WORKER = './offline.js';
/** The whole site. The worker leaves alone what is not in its list. */
const SCOPE = './';

const isStored = ({ state }: ServiceWorker) =>
  state === 'installed' || state === 'activating' || state === 'activated';

const asOfflineWorker = (worker: ServiceWorker): OfflineWorker => ({
  get isStored() {
    return isStored(worker);
  },
  ask: (message: Message) =>
    new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => {
        port1.close();
        resolve(data === true);
      };
      worker.postMessage(message, [port2]);
    }),
  whenStored: () =>
    new Promise((resolve) => {
      const look = () => {
        if (!isStored(worker) && worker.state !== 'redundant') return;
        worker.removeEventListener('statechange', look);
        resolve(isStored(worker));
      };
      worker.addEventListener('statechange', look);
      look();
    }),
});

function asOfflineWorkers(registration: ServiceWorkerRegistration | undefined): OfflineWorkers {
  const { active, waiting, installing } = registration ?? {};
  const next = installing ?? waiting;
  return {
    active: active ? asOfflineWorker(active) : null,
    next: next ? asOfflineWorker(next) : null,
  };
}

function connectWorkers(): OfflineSurroundings['workers'] {
  // The development server has no fixed list of files.
  if (import.meta.env.DEV || !__HAS_OFFLINE__ || !('serviceWorker' in navigator)) return null;
  const { serviceWorker } = navigator;
  return {
    register: async () => asOfflineWorkers(await serviceWorker.register(WORKER, { scope: SCOPE })),
    find: async () => asOfflineWorkers(await serviceWorker.getRegistration(SCOPE)),
    update: async () => {
      const registration = await serviceWorker.getRegistration(SCOPE);
      await registration?.update();
      return asOfflineWorkers(registration);
    },
    dropOld: async () => {
      const { href } = new URL(`./${OLD_PAGE}`, location.href);
      const all = await serviceWorker.getRegistrations();
      await all.find(({ scope }) => scope === href)?.unregister();
    },
    whenSwitched: () =>
      new Promise((resolve) => {
        serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      }),
  };
}

export const browser: OfflineSurroundings = {
  workers: connectWorkers(),
  onOnline: (work) => addEventListener('online', work),
  onInstallable: (work) =>
    addEventListener('beforeinstallprompt', (event) => {
      // The menu asks instead.
      event.preventDefault();
      work(async () => {
        await (event as InstallEvent).prompt();
      });
    }),
  onInstalled: (work) => addEventListener('appinstalled', work),
  reload: () => location.reload(),
  clock,
};
