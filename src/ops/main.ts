// Demo tools: the system map, the chaos buttons, the load and the final check. Not part of the product.
import { prepareDatabase } from '../shared/db.ts';
import { errorText, log } from '../shared/log.ts';
import { createRedis } from '../shared/redis.ts';
import { createServer, start } from '../shared/service.ts';
import { control } from './docker.ts';
import { FailureDemo, healEverything } from './failureDemo.ts';
import { sendLoad } from './load.ts';
import { SystemWatcher } from './systemState.ts';

const app = createServer();
await prepareDatabase();
const redis = createRedis();
await redis.connect();
const watcher = new SystemWatcher(redis);
await watcher.start();
const demo = new FailureDemo(watcher);

app.get('/ops/state', async () => ({ system: watcher.state, demo: demo.state }));

const CHAOS: Record<string, () => Promise<unknown>> = {
  'kill-worker-1': () => control('worker-1', 'kill'),
  'kill-worker-2': () => control('worker-2', 'kill'),
  'kill-worker-3': () => control('worker-3', 'kill'),
  'restart-rabbitmq': () => control('rabbitmq', 'restart'),
  'stop-api-1': () => control('api-1', 'stop'),
  'stop-api-2': () => control('api-2', 'stop'),
  heal: healEverything,
};

// Other websites cannot send this header without permission, so they cannot press our buttons.
app.addHook('preHandler', async (request, reply) => {
  if (request.method === 'POST' && request.headers['x-demo-control'] !== 'yes') {
    return reply.code(403).send({ error: 'Send the header x-demo-control: yes' });
  }
});

app.post('/ops/demo', async (_request, reply) =>
  demo.start() ? { started: true } : reply.code(409).send({ error: 'The demo is already running' }));

app.post('/ops/load', async () => {
  log('load: 30 simulated jobs');
  void sendLoad(30, 6);
  return { started: true };
});

app.post<{ Params: { action: string } }>('/ops/chaos/:action', async (request, reply) => {
  const { action } = request.params;
  if (!Object.hasOwn(CHAOS, action)) return reply.code(404).send({ error: 'Unknown action' });
  if (demo.state.running) return reply.code(409).send({ error: 'Please wait until the failure demo is finished' });
  log(`CHAOS button: ${action}`);
  // Answer now. A container can take some seconds, and the map shows the result anyway.
  CHAOS[action]().catch((error) => log(`CHAOS ${action} did not work: ${errorText(error)}`));
  return { started: true };
});

await start(app);
