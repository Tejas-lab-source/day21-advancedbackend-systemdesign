import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { config } from '../../src/shared/config.ts';
import { db } from '../../src/shared/db.ts';
import { FAIL_MARKER } from '../../src/worker/model.ts';
import { claim, failAndRefund, reserveCredits, runJob, saveResult } from '../../src/worker/saga.ts';
import { connect, creditsOf, eventsOf, ledgerOf, newJob, newUser, statusOf } from './helpers.ts';

const { redis, close } = await connect();
after(close);

test('success: credits are paid once and the result is saved', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  assert.equal(await runJob(job.id, redis), 'completed');
  assert.equal(await creditsOf(user), 95);
  assert.deepEqual(await ledgerOf(job.id), ['reserve 5']);
  assert.deepEqual(await eventsOf(job.id), ['job.accepted', 'credits.reserved', 'job.completed']);
});

test('model failure: the job fails and the credits come back', async () => {
  const user = await newUser(100);
  const job = await newJob(user, FAIL_MARKER);
  assert.equal(await runJob(job.id, redis), 'failed');
  assert.equal(await creditsOf(user), 100);
  assert.deepEqual(await ledgerOf(job.id), ['reserve 5', 'refund 5']);
});

test('not enough credits: the job fails and nothing moves', async () => {
  const user = await newUser(3);
  const job = await newJob(user);
  assert.equal(await runJob(job.id, redis), 'failed');
  assert.equal(await creditsOf(user), 3);
  assert.deepEqual(await ledgerOf(job.id), []);
});

test('the same message again after the job is finished changes nothing', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  await runJob(job.id, redis);
  assert.equal(await runJob(job.id, redis), 'already finished');
  assert.equal(await creditsOf(user), 95);
});

test('a worker dies after taking credits: the next worker does not take them again', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  const firstTry = await claim(job.id);
  await reserveCredits(firstTry!);
  // The first worker is dead now. RabbitMQ gives the job to another one.
  assert.equal(await runJob(job.id, redis), 'completed');
  assert.equal(await creditsOf(user), 95);
  assert.deepEqual(await ledgerOf(job.id), ['reserve 5']);
});

test('fencing: a slow old worker can not save, refund or reserve after a new worker took over', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  const oldWorker = (await claim(job.id))!;
  const newWorker = (await claim(job.id))!;
  assert.equal(newWorker.attempt, oldWorker.attempt + 1);

  await assert.rejects(reserveCredits(oldWorker));
  await assert.rejects(saveResult(oldWorker, 'old result'));
  await assert.rejects(failAndRefund(oldWorker, 'old error'));
  assert.equal(await statusOf(job.id), 'running');

  await reserveCredits(newWorker);
  await saveResult(newWorker, 'new result');
  const { rows } = await db.query('select result from jobs where id = $1', [job.id]);
  assert.equal(rows[0].result, 'new result');
});

test('two workers run the same job at the same moment: the user sees one ending', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  const outcomes = await Promise.all([runJob(job.id, redis), runJob(job.id, redis)]);
  assert.deepEqual(outcomes.sort(), ['completed', 'taken over']);
  assert.equal(await creditsOf(user), 95);
  assert.equal((await eventsOf(job.id)).filter((kind) => kind === 'job.completed').length, 1);
});

test('a job that crashes every worker is stopped and refunded', async () => {
  const user = await newUser(100);
  const job = await newJob(user);
  for (let i = 0; i < config.maxAttempts; i++) await reserveCredits((await claim(job.id))!);
  assert.equal(await runJob(job.id, redis), 'failed');
  assert.equal(await creditsOf(user), 100);
});
