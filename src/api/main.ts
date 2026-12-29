// The job API. It saves the job and answers fast. The real work happens later, in a worker.
import { createServer, start } from '../shared/service.ts';
import { prepareDatabase } from '../shared/db.ts';
import { log } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';
import { createRedis } from '../shared/redis.ts';
import { readTrace, saveSpan } from '../shared/trace.ts';
import type { JobType } from '../shared/types.ts';
import { acceptJob, findProblem, getAnalytics, getCredits, getJob, listJobs } from './jobs.ts';
import { LiveFeed } from './liveFeed.ts';
import { startRelay } from './outboxRelay.ts';

const app = createServer();
await prepareDatabase();
const redis = createRedis();
await redis.connect();
const liveFeed = new LiveFeed(redis);
await liveFeed.start();
await startRelay(redis);

// The gateway has already checked who the user is. The API port is not open to the outside.
const userOf = (headers: Record<string, unknown>) => String(headers['x-user-id']);

app.post<{ Body: { type: JobType; input: string } }>('/api/jobs', async (request, reply) => {
  const started = Date.now();
  const idempotencyKey = request.headers['idempotency-key'] as string;
  const problem = findProblem(request.body, idempotencyKey);
  if (problem) return reply.code(400).send({ error: problem });

  const userId = userOf(request.headers);
  const correlationId = String(request.headers['x-correlation-id']);
  const { type, input } = request.body;
  const { job, isNew, isSameRequest } = await acceptJob({ userId, type, input, idempotencyKey, correlationId });

  if (!isSameRequest) {
    return reply.code(422).send({ error: 'This Idempotency-Key was already used for a different job' });
  }
  if (isNew) {
    traffic.inc({ from: 'api', to: 'postgres' });
    saveSpan(redis, correlationId, 'save job + outbox', started);
    log(`202 accepted ${type} job ${job.id.slice(0, 8)} from ${userId}, saved with its outbox message`, correlationId);
  } else {
    log(`202 repeated request, same job ${job.id.slice(0, 8)} returned, nothing created`, job.correlation_id);
  }
  return reply.code(202).header('x-idempotent-replay', String(!isNew)).send(job);
});

app.get('/api/jobs', async (request) => listJobs(userOf(request.headers)));

app.get<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) =>
  (await getJob(userOf(request.headers), request.params.id)) ?? reply.code(404).send({ error: 'Job not found' }));

app.get<{ Params: { id: string } }>('/api/jobs/:id/trace', async (request, reply) => {
  const job = await getJob(userOf(request.headers), request.params.id);
  if (!job) return reply.code(404).send({ error: 'Job not found' });
  return { correlationId: job.correlation_id, spans: await readTrace(redis, job.correlation_id) };
});

app.get('/api/me', async (request) => {
  const user = userOf(request.headers);
  return { user, credits: await getCredits(user) };
});

app.get('/api/analytics', async () => getAnalytics());

app.get('/api/live', async (request, reply) => {
  reply.hijack(); // the answer stays open
  await liveFeed.add(userOf(request.headers), reply.raw, request.headers['last-event-id'] as string | undefined);
});

await start(app, () => liveFeed.close());
