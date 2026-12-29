import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Resolves once no other process holds this port, and then holds it until
 * `release` or the end of this process, however it ends.
 */
export async function takeTurn(
  port: number,
  { onWait, pause = 500 }: { onWait: () => void; pause?: number },
): Promise<{ release: () => Promise<void> }> {
  for (let isFirst = true; ; isFirst = false) {
    const server = createServer();
    const isFree = await new Promise<boolean>((resolve, reject) => {
      server.once('listening', () => resolve(true));
      server.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EADDRINUSE') resolve(false);
        else reject(error);
      });
      server.listen(port, '127.0.0.1');
    });
    if (isFree) {
      server.unref();
      return { release: () => new Promise((resolve) => server.close(() => resolve())) };
    }
    if (isFirst) onWait();
    await sleep(pause);
  }
}
