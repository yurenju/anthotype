// What `Offline` needs from the browser. No decisions here, because unit tests
// replace all of it.
import { clock } from '../page.ts';
import type { OfflineSurroundings, Program, Programs } from './offline.ts';
import type { Message } from './program.ts';

/** Only Chromium has it, so TypeScript does not know it. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}

/** Where vite.config.ts puts the worker, next to the page. */
const WORKER = './offline.js';
/** Only this page. The library next to it always comes from the server. */
const SCOPE = __HAS_LIBRARY__ ? './edit' : './';

const isStored = ({ state }: ServiceWorker) =>
  state === 'installed' || state === 'activating' || state === 'activated';

const asProgram = (worker: ServiceWorker): Program => ({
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

function asPrograms(registration: ServiceWorkerRegistration | undefined): Programs {
  const { active, waiting, installing } = registration ?? {};
  const next = installing ?? waiting;
  return { active: active ? asProgram(active) : null, next: next ? asProgram(next) : null };
}

function connectPrograms(): OfflineSurroundings['programs'] {
  // The development server has no fixed list of files.
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return null;
  const { serviceWorker } = navigator;
  return {
    register: async () => asPrograms(await serviceWorker.register(WORKER, { scope: SCOPE })),
    find: async () => asPrograms(await serviceWorker.getRegistration(SCOPE)),
    update: async () => {
      const registration = await serviceWorker.getRegistration(SCOPE);
      await registration?.update();
      return asPrograms(registration);
    },
    whenSwitched: () =>
      new Promise((resolve) => {
        serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      }),
  };
}

export const browser: OfflineSurroundings = {
  programs: connectPrograms(),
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
