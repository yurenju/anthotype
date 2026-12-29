import { answerFailure, createApp } from './app.ts';
import { diagnostics, logRequests } from './diagnostics.ts';
import { library } from './library/routes.ts';
import { guard } from './login/guard.ts';
import { login } from './login/routes.ts';
import { scheduled } from './scheduled.ts';
import { tryCheckStatus } from './status.ts';

const app = createApp();
app.use(logRequests);
app.use(guard);
app.route('/', login);
app.route('/', library);
app.route('/', diagnostics);

app.get('/api/status', async (c) => {
  const status = await tryCheckStatus(c.env);
  return status.ok ? c.json(status.value) : answerFailure(c, status.error);
});

export default Object.assign(app, { scheduled });
