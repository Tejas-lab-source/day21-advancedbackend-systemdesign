// The saga: reserve credits -> run the model -> save the result. If the model fails: refund the credits.
//
// The same job can arrive twice, and two workers can even run it at the same moment. Two rules make that safe:
//   1. Each claim raises jobs.attempt. A write with an old attempt number changes nothing ("fencing").
//   2. The ledger allows one reserve and one refund per job.
import { config } from '../shared/config.ts';
import { db, inTransaction, type Tx } from '../shared/db.ts';
import { errorText, log } from '../shared/log.ts';
import { modelSeconds, traffic } from '../shared/metrics.ts';
import { jobEvent, queueJobEvent } from '../shared/outbox.ts';
import { appendEvents, type Redis } from '../shared/redis.ts';
import { traced } from '../shared/trace.ts';
import type { Job } from '../shared/types.ts';
import { runModel } from './model.ts';

export type Outcome = 'completed' | 'failed' | 'already finished' | 'taken over';

/** Another worker has claimed this job after us. We must stop and change nothing. */
class TakenOver extends Error {}
/** A problem that the user should see. Trying again would not help. */
class JobFailed extends Error {}

export async function runJob(jobId: string, redis: Redis): Promise<Outcome> {
  const job = await claim(jobId);
  if (!job) return 'already finished';

  const id = job.correlation_id;
  const step = <T>(name: string, work: () => Promise<T>) =>
    traced(redis, id, job.attempt > 1 ? `${name} (attempt ${job.attempt})` : name, work);
  if (job.attempt > 1) log(`job ${jobId.slice(0, 8)} was started before, this is attempt ${job.attempt}`, id);

  try {
    if (job.attempt > config.maxAttempts) throw new JobFailed(`Stopped after ${config.maxAttempts} attempts`);
    await step('reserve credits', () => reserveCredits(job));
    const result = await step('run model', () => callModel(job, redis));
    await step('save result', () => saveResult(job, result));
    log(`saga done: job ${jobId.slice(0, 8)} completed, ${job.cost} credit(s) spent`, id);
    return 'completed';
  } catch (error) {
    if (error instanceof TakenOver) return stopQuietly(job);
    if (!(error instanceof JobFailed)) throw error; // for example the database is down: the message must come back
    try {
      const refunded = await step('refund credits', () => failAndRefund(job, error.message));
      log(`saga undone: job ${jobId.slice(0, 8)} failed (${error.message}), ${refunded} credit(s) refunded`, id);
      return 'failed';
    } catch (refundError) {
      if (refundError instanceof TakenOver) return stopQuietly(job);
      throw refundError;
    }
  }
}

function stopQuietly(job: Job): Outcome {
  log(`job ${job.id.slice(0, 8)} attempt ${job.attempt} is old, another worker owns it now. Nothing saved`, job.correlation_id);
  return 'taken over';
}

/** Makes this worker the owner of the job. Gives nothing back if the job is already finished. */
export async function claim(jobId: string): Promise<Job | undefined> {
  const { rows } = await db.query<Job>(
    `update jobs set status = 'running', attempt = attempt + 1, worker = $2
     where id = $1 and status in ('queued', 'running')
     returning *`,
    [jobId, config.service],
  );
  return rows[0];
}

/** Step 1. Takes the credits, but only once per job, even if this step runs again. */
export async function reserveCredits(job: Job) {
  await inTransaction(async (tx) => {
    await lockIfOwner(tx, job);
    const added = await tx.query(
      `insert into credit_ledger (job_id, kind, user_id, amount) values ($1, 'reserve', $2, $3)
       on conflict do nothing`,
      [job.id, job.user_id, job.cost],
    );
    if (added.rowCount === 0) return; // an earlier attempt has already reserved them
    const paid = await tx.query(
      'update users set credits = credits - $2 where id = $1 and credits >= $2', [job.user_id, job.cost]);
    if (paid.rowCount === 0) throw new JobFailed('Not enough credits'); // the rollback also removes the ledger line
    await queueJobEvent(tx, jobEvent(job, { kind: 'credits.reserved', credits: job.cost, worker: config.service }));
  });
}

/** Step 2. Takes seconds, so it runs outside any transaction. */
async function callModel(job: Job, redis: Redis) {
  const stopTimer = modelSeconds.startTimer();
  try {
    return await runModel(job.type, job.input, (progress, step) => {
      // Sent directly, not through the outbox. If one progress tick is lost, the next one fixes it.
      appendEvents(redis, [jobEvent(job, { kind: 'job.progress', progress, step, worker: config.service })])
        .then(() => traffic.inc({ from: config.service, to: 'redis' }), () => {});
    });
  } catch (error) {
    throw new JobFailed(errorText(error));
  } finally {
    stopTimer();
  }
}

/** Step 3. One update changes the result and the status together. */
export async function saveResult(job: Job, result: string) {
  await inTransaction(async (tx) => {
    const { rows } = await tx.query<Job>(
      `update jobs set status = 'completed', result = $3, finished_at = now()
       where id = $1 and attempt = $2 and status = 'running'
       returning *`,
      [job.id, job.attempt, result],
    );
    if (!rows[0]) throw new TakenOver();
    await queueJobEvent(tx, jobEvent(rows[0], {
      kind: 'job.completed', result, credits: job.cost, worker: config.service, durationMs: durationOf(rows[0]),
    }));
  });
}

/** The undo step. Marks the job failed and gives back what was reserved, in one transaction. */
export async function failAndRefund(job: Job, reason: string): Promise<number> {
  return inTransaction(async (tx) => {
    const { rows } = await tx.query<Job>(
      `update jobs set status = 'failed', error = $3, finished_at = now()
       where id = $1 and attempt = $2 and status = 'running'
       returning *`,
      [job.id, job.attempt, reason],
    );
    if (!rows[0]) throw new TakenOver();
    // Copies the reserve line. If nothing was reserved, there is nothing to give back.
    const refund = await tx.query<{ amount: number }>(
      `insert into credit_ledger (job_id, kind, user_id, amount)
       select job_id, 'refund', user_id, amount from credit_ledger where job_id = $1 and kind = 'reserve'
       on conflict do nothing
       returning amount`,
      [job.id],
    );
    const credits = refund.rows[0]?.amount ?? 0;
    await tx.query('update users set credits = credits + $2 where id = $1', [job.user_id, credits]);
    await queueJobEvent(tx, jobEvent(rows[0], {
      kind: 'job.failed', error: reason, credits, worker: config.service, durationMs: durationOf(rows[0]),
    }));
    return credits;
  });
}

/** Stops here if another worker has a newer attempt. The lock keeps it true until the transaction ends. */
async function lockIfOwner(tx: Tx, job: Job) {
  const { rowCount } = await tx.query(
    `select 1 from jobs where id = $1 and attempt = $2 and status = 'running' for update`, [job.id, job.attempt]);
  if (rowCount === 0) throw new TakenOver();
}

const durationOf = (job: Job) => job.finished_at!.getTime() - job.created_at.getTime();
