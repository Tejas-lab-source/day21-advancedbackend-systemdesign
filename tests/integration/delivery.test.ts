import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import amqplib from 'amqplib';
import { acceptJob } from '../../src/api/jobs.ts';
import { LiveFeed } from '../../src/api/liveFeed.ts';
import { relayBatch } from '../../src/api/outboxRelay.ts';
import { isAllowed } from '../../src/gateway/rateLimit.ts';
import { checkJobs } from '../../src/ops/check.ts';
import { countEvent } from '../../src/projector/project.ts';
import { config } from '../../src/shared/config.ts';
import { db, inTransaction } from '../../src/shared/db.ts';
import { sleep } from '../../src/shared/log.ts';
import { jobEvent } from '../../src/shared/outbox.ts';
import { JOBS_QUEUE, JobPublisher } from '../../src/shared/rabbit.ts';
import { appendEvents, EVENTS_STREAM } from '../../src/shared/redis.ts';
import type { JobMessage } from '../../src/shared/types.ts';
import { runJob } from '../../src/worker/saga.ts';
import { connect, newJob, newUser } from './helpers.ts';

const { redis, close } = await connect();
after(close);

test('ten equal requests at the same moment create one job and one message', async () => {
  const userId = await newUser();
  const request = { userId, type: 'classify' as const, input: 'hi', idempotencyKey: randomUUID(), correlationId: randomUUID() };
  const answers = await Promise.all(Array.from({ length: 10 }, () => acceptJob(request)));
  assert.equal(new Set(answers.map((answer) => answer.job.id)).size, 1);
  assert.equal(answers.filter((answer) => answer.isNew).length, 1);
  const { rows } = await db.query(
    `select count(*)::int as n from outbox where destination = 'rabbitmq' and payload->>'jobId' = $1`, [answers[0].job.id]);
  assert.equal(rows[0].n, 1);

  const other = await acceptJob({ ...request, input: 'something else' });
  assert.equal(other.isSameRequest, false);
});

test('outbox: a broken broker loses nothing, and two relays never take the same message', async () => {
  await db.query('update outbox set sent_at = now()'); // forget messages of other tests
  const user = await newUser();
  const jobs = await Promise.all(Array.from({ length: 150 }, () => newJob(user)));

  await assert.rejects(relayBatch('rabbitmq', async () => { throw new Error('broker is down'); }));

  const sent: string[] = [];
  const relay = () => relayBatch('rabbitmq', async (rows) => {
    await sleep(50); // long enough for both relays to overlap
    sent.push(...rows.map((row) => (row.payload as JobMessage).jobId));
  });
  await Promise.all([relay(), relay()]);
  await relay();
  assert.deepEqual(sent.sort(), jobs.map((job) => job.id).sort());
});

test('a database connection that breaks in the middle does not crash the service', async () => {
  await assert.rejects(inTransaction((tx) => tx.query('select pg_terminate_backend(pg_backend_pid())')));
  assert.equal((await db.query('select 1 as one')).rows[0].one, 1);
});

test('a published job is really in RabbitMQ', async () => {
  const publisher = new JobPublisher();
  const connection = await publisher.connect();
  await connection.waitForConnect();
  const message = { jobId: randomUUID(), correlationId: randomUUID() };
  for (let i = 0; i < 50; i++) {
    const done = await publisher.publish([message]).then(() => true, () => false);
    if (done) break;
    await sleep(100); // the channel may need a moment
  }
  const reader = await amqplib.connect(config.rabbitUrl);
  const channel = await reader.createChannel();
  const received = await channel.get(JOBS_QUEUE, { noAck: true });
  assert.deepEqual(received && JSON.parse(received.content.toString()), message);
  await reader.close();
  await connection.close();
});

test('analytics: the same event twice is counted once', async () => {
  const event = jobEvent(await newJob(await newUser()), { kind: 'job.completed', credits: 5, durationMs: 1000 });
  assert.equal(await countEvent(event), true);
  assert.equal(await countEvent(event), false);
});

test('live feed: after a reconnect the user gets the missed events, and only their own', async () => {
  const [alice, bob] = [await newUser(), await newUser()];
  const [aliceJob, bobJob] = [await newJob(alice), await newJob(bob)];
  await appendEvents(redis, [jobEvent(aliceJob, { kind: 'job.progress', progress: 20 })]);
  const lastSeen = (await redis.xRevRange(EVENTS_STREAM, '+', '-', { COUNT: 1 }))![0].id;
  // These two arrive while Alice is offline.
  await appendEvents(redis, [jobEvent(bobJob, { kind: 'job.completed' })]);
  await appendEvents(redis, [jobEvent(aliceJob, { kind: 'job.completed' })]);

  const feed = new LiveFeed(redis);
  await feed.start();
  const server = http.createServer((_request, response) => void feed.add(alice, response, lastSeen)).listen(0);
  const response = await fetch(`http://localhost:${(server.address() as AddressInfo).port}`);
  let text = '';
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  while (!text.includes('job.completed')) text += (await reader.read()).value ?? '';

  await appendEvents(redis, [jobEvent(aliceJob, { kind: 'job.failed' })]); // and a new event arrives live
  while (!text.includes('job.failed')) text += (await reader.read()).value ?? '';
  assert.equal(text.includes('job.progress'), false); // seen before
  assert.equal(text.includes(bobJob.id), false);
  assert.equal(text.match(/^data:/gm)?.length, 2);
  await reader.cancel();
  server.close();
  feed.close();
});

test('rate limit: a burst is allowed, then the user must wait', async () => {
  const user = `rate-${randomUUID()}`;
  const answers = [];
  for (let i = 0; i < 5; i++) answers.push(await isAllowed(redis, user, 5, 3));
  assert.deepEqual(answers.slice(0, 4), [true, true, true, false]);
  await sleep(300); // at 5 per second, one new token needs 200 ms
  assert.equal(await isAllowed(redis, user, 5, 3), true);
});

// The final check is our proof, so it must be able to say "no".
test('the final check passes for good jobs and finds each kind of damage', async () => {
  const user = await newUser();
  const job = await newJob(user);
  const accepted = new Map([[job.id, job.idempotency_key]]);
  const failedLines = async (events?: () => number) =>
    (await checkJobs(accepted, events)).lines.filter((line) => !line.passed).map((line) => line.name);

  assert.ok((await failedLines()).includes('Every accepted job is finished'));
  await runJob(job.id, redis);
  const ours = (names: string[]) => names.filter((name) => !name.startsWith('Analytics')); // no projector runs here
  assert.deepEqual(ours(await failedLines(() => 1)), []);
  assert.ok((await failedLines(() => 2)).includes('Users saw each job finish exactly once'));

  await db.query('update users set credits = credits + 1 where id = $1', [user]);
  assert.ok((await failedLines()).includes('Every user balance matches the ledger'));
  await db.query('update users set credits = credits - 1 where id = $1', [user]); // repair it for the next run
  await db.query(`update jobs set status = 'failed', result = null where id = $1`, [job.id]);
  assert.ok((await failedLines()).includes('Failed jobs: credits refunded'));
});
