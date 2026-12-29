// The front door. It answers: who are you, are you too fast, and which API instance is free?
import { randomUUID } from 'node:crypto';
import fastifyStatic from '@fastify/static';
import { config, parseApiKeys } from '../shared/config.ts';
import { log } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';
import { createRedis } from '../shared/redis.ts';
import { createServer, start } from '../shared/service.ts';
import { saveSpan } from '../shared/trace.ts';
import { forward, UpstreamPool } from './proxy.ts';
import { isAllowed } from './rateLimit.ts';

const app = createServer();
const redis = createRedis();
await redis.connect();

const userByKey = parseApiKeys(config.apiKeys);
const apiPool = new UpstreamPool(config.apiUrls);
const opsPool = new UpstreamPool([config.opsUrl]);

// Keep the body as raw bytes: the gateway only passes it on.
app.removeContentTypeParser('application/json');
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

/** API clients send the key in a header. The browser sends it in a cookie that JavaScript cannot read. */
function findUser(headers: { authorization?: string; cookie?: string }) {
  const key = headers.authorization?.replace(/^Bearer /, '') ?? /(?:^|; )api_key=([^;]+)/.exec(headers.cookie ?? '')?.[1];
  return key ? userByKey.get(key) : undefined;
}

// Demo sign-in without a password. The users are simulated.
app.post('/api/session', async (request, reply) => {
  const { user } = JSON.parse(String(request.body)) as { user: string };
  const key = [...userByKey].find(([, name]) => name === user)?.[0];
  if (!key) return reply.code(404).send({ error: 'Unknown demo user' });
  reply.header('set-cookie', `api_key=${key}; HttpOnly; SameSite=Strict; Path=/`);
  return { user };
});

app.all('/api/*', async (request, reply) => {
  const started = Date.now();
  const correlationId = randomUUID(); // born here, and kept until the result is shown
  traffic.inc({ from: 'user', to: 'gateway' });

  const user = findUser(request.headers);
  if (!user) return reply.code(401).send({ error: 'Missing or wrong API key' });

  if (!(await isAllowed(redis, user))) {
    log(`429 ${user} is sending too fast`, correlationId);
    return reply.code(429).header('retry-after', '1').send({ error: 'Too many requests, please slow down' });
  }

  await forward(apiPool, request, reply, { 'x-correlation-id': correlationId, 'x-user-id': user });
  if (request.method === 'POST') saveSpan(redis, correlationId, `${request.method} ${request.url}`, started);
});

// The demo control panel. It has no login: the port is open only on your own laptop.
app.all('/ops/*', (request, reply) => forward(opsPool, request, reply, {}));

await app.register(fastifyStatic, { root: new URL('../../web/dist', import.meta.url).pathname });

void apiPool.watch();
await start(app);
