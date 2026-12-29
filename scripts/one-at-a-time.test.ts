import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { takeTurn } from './one-at-a-time.ts';

async function findFreePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('the second one says that it waits, and starts when the first is done', async () => {
  const port = await findFreePort();
  const events: string[] = [];
  const first = await takeTurn(port, { onWait: () => events.push('first waits') });

  const waits = Promise.withResolvers<void>();
  const second = takeTurn(port, {
    pause: 1,
    onWait: () => {
      events.push('second waits');
      waits.resolve();
    },
  }).then((turn) => {
    events.push('second starts');
    return turn;
  });
  await waits.promise;
  events.push('first ends');
  await first.release();
  await (await second).release();

  assert.deepEqual(events, ['second waits', 'first ends', 'second starts']);
});
