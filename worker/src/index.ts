import { answerFailure, createApp } from './app.ts';
import { tryCheckStatus } from './status.ts';

const app = createApp();

app.get('/api/status', async (c) => {
  const status = await tryCheckStatus(c.env);
  return status.ok ? c.json(status.value) : answerFailure(c, status.error);
});

export default app;
