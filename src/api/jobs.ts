import { randomUUID } from 'node:crypto';
import { db, inTransaction } from '../shared/db.ts';
import { jobEvent, queueJobEvent, queueJobMessage } from '../shared/outbox.ts';
import { JOB_COST, JOB_TYPES, type Job, type JobType } from '../shared/types.ts';

export type NewJob = { userId: string; type: JobType; input: string; idempotencyKey: string; correlationId: string };

/** Returns a problem to show to the user, or undefined when the input is fine. */
export function findProblem(body: { type?: unknown; input?: unknown } | undefined, idempotencyKey: unknown) {
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 100) {
    return 'Send an Idempotency-Key header with 8 to 100 characters';
  }
  if (!JOB_TYPES.includes(body?.type as JobType)) return `"type" must be one of: ${JOB_TYPES.join(', ')}`;
  if (typeof body?.input !== 'string' || !body.input.trim()) return '"input" must be a text';
  if (body.input.length > 20_000) return '"input" is too long (20,000 characters at most)';
  return undefined;
}

/**
 * Saves a job, its queue message and its first event, all in one transaction.
 * The same idempotency key always gives back the same job.
 */
export async function acceptJob(request: NewJob): Promise<{ job: Job; isNew: boolean; isSameRequest: boolean }> {
  return inTransaction(async (tx) => {
    const inserted = await tx.query<Job>(
      `insert into jobs (id, user_id, type, input, cost, correlation_id, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (user_id, idempotency_key) do nothing
       returning *`,
      [randomUUID(), request.userId, request.type, request.input, JOB_COST[request.type],
        request.correlationId, request.idempotencyKey],
    );
    const job = inserted.rows[0];
    if (job) {
      await queueJobMessage(tx, { jobId: job.id, correlationId: job.correlation_id });
      await queueJobEvent(tx, jobEvent(job, { kind: 'job.accepted' }));
      return { job, isNew: true, isSameRequest: true };
    }

    const existing = await tx.query<Job>(
      'select * from jobs where user_id = $1 and idempotency_key = $2',
      [request.userId, request.idempotencyKey],
    );
    const first = existing.rows[0];
    // The same key with other content is a mistake in the client. Do not hide it.
    const isSameRequest = first.type === request.type && first.input === request.input;
    return { job: first, isNew: false, isSameRequest };
  });
}

export async function listJobs(userId: string) {
  const { rows } = await db.query<Job>(
    'select * from jobs where user_id = $1 order by created_at desc limit 30', [userId]);
  return rows;
}

export async function getJob(userId: string, jobId: string) {
  // Compare as text, so a broken ID gives "not found" and not a database error.
  const { rows } = await db.query<Job>('select * from jobs where user_id = $1 and id::text = $2', [userId, jobId]);
  return rows[0];
}

export async function getCredits(userId: string): Promise<number> {
  const { rows } = await db.query('select credits from users where id = $1', [userId]);
  return rows[0].credits;
}

/** The analytics page reads ready-made totals. It never scans the jobs table. */
export async function getAnalytics() {
  const [byType, byMinute] = await Promise.all([
    db.query(`select type, completed, failed, credits_spent, credits_refunded,
                     round(total_duration_ms::numeric / nullif(completed, 0))::int as average_ms
              from analytics_by_type order by type`),
    db.query(`select minute, completed, failed from analytics_by_minute
              where minute > now() - interval '30 minutes' order by minute`),
  ]);
  return { byType: byType.rows, byMinute: byMinute.rows };
}
