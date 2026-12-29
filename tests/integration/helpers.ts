import { randomUUID } from 'node:crypto';
import { acceptJob } from '../../src/api/jobs.ts';
import { db, prepareDatabase } from '../../src/shared/db.ts';
import { createRedis } from '../../src/shared/redis.ts';
import type { JobType } from '../../src/shared/types.ts';

export async function connect() {
  await prepareDatabase();
  const redis = createRedis();
  await redis.connect();
  return { redis, close: async () => { redis.destroy(); await db.end(); } };
}

/** Every test gets its own user, so tests do not disturb each other. */
export async function newUser(credits = 100) {
  const id = `user-${randomUUID().slice(0, 8)}`;
  await db.query('insert into users values ($1, $2, $2)', [id, credits]);
  return id;
}

export async function newJob(userId: string, input = 'Some text.', type: JobType = 'report') {
  const { job } = await acceptJob({
    userId, type, input, idempotencyKey: randomUUID(), correlationId: randomUUID(),
  });
  return job;
}

export async function creditsOf(userId: string): Promise<number> {
  return (await db.query('select credits from users where id = $1', [userId])).rows[0].credits;
}

export async function ledgerOf(jobId: string): Promise<string[]> {
  const { rows } = await db.query('select kind, amount from credit_ledger where job_id = $1 order by kind desc', [jobId]);
  return rows.map((row) => `${row.kind} ${row.amount}`);
}

export async function eventsOf(jobId: string): Promise<string[]> {
  const { rows } = await db.query(
    `select payload->>'kind' as kind from outbox where destination = 'redis' and payload->>'jobId' = $1 order by id`, [jobId]);
  return rows.map((row) => row.kind);
}

export async function statusOf(jobId: string): Promise<string> {
  return (await db.query('select status from jobs where id = $1', [jobId])).rows[0].status;
}
