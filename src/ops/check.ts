import { db } from '../shared/db.ts';

export type CheckLine = { name: string; passed: boolean; detail: string };
export type CheckReport = {
  passed: boolean;
  lines: CheckLine[];
  facts: { accepted: number; completed: number; failed: number; creditsSpent: number; creditsRefunded: number; ranMoreThanOnce: number };
};

/**
 * The final proof. It does not trust the workers: it compares what clients were promised
 * with the jobs, the credit ledger, the balances and the analytics.
 *
 * `accepted` maps each job ID the client got to its idempotency key.
 * `finalEventsOf` says how many different "finished" messages the user saw live.
 */
export async function checkJobs(
  accepted: Map<string, string>, finalEventsOf?: (jobId: string) => number,
): Promise<CheckReport> {
  const ids = [...accepted.keys()];
  const { rows: jobs } = await db.query(
    `select j.id, j.status, j.cost, j.attempt, j.result is not null as has_result,
            coalesce(sum(l.amount) filter (where l.kind = 'reserve'), 0)::int as reserved,
            coalesce(sum(l.amount) filter (where l.kind = 'refund'), 0)::int as refunded
     from jobs j left join credit_ledger l on l.job_id = j.id
     where j.id = any($1) group by j.id`, [ids]);
  const { rows: keys } = await db.query(
    'select count(*)::int as jobs from jobs where idempotency_key = any($1)', [[...new Set(accepted.values())]]);
  const { rows: wrongBalances } = await db.query(
    `select u.id from users u
     left join credit_ledger l on l.user_id = u.id
     group by u.id
     having u.credits <> u.starting_credits
       - coalesce(sum(l.amount) filter (where l.kind = 'reserve'), 0)
       + coalesce(sum(l.amount) filter (where l.kind = 'refund'), 0)`);
  const { rows: [totals] } = await db.query(
    `select (select count(*)::int from jobs where status in ('completed', 'failed')) as finished,
            (select coalesce(sum(completed + failed), 0)::int from analytics_by_type) as counted`);

  const completed = jobs.filter((job) => job.status === 'completed');
  const failed = jobs.filter((job) => job.status === 'failed');
  const unfinished = ids.length - completed.length - failed.length;
  const badCompleted = completed.filter((job) => !job.has_result || job.reserved !== job.cost || job.refunded !== 0);
  const badFailed = failed.filter((job) => job.has_result || job.reserved !== job.refunded);

  const lines: CheckLine[] = [
    line('Every accepted job is finished', ids.length > 0 && unfinished === 0,
      `${completed.length + failed.length} of ${ids.length}`),
    line('No request created two jobs', keys[0].jobs === new Set(accepted.values()).size,
      `${new Set(accepted.values()).size} requests, ${keys[0].jobs} jobs`),
    line('Completed jobs: one result, paid once', badCompleted.length === 0,
      `${completed.length - badCompleted.length} of ${completed.length}`),
    line('Failed jobs: credits refunded', badFailed.length === 0,
      `${failed.length - badFailed.length} of ${failed.length}`),
    line('Every user balance matches the ledger', wrongBalances.length === 0,
      wrongBalances.length === 0 ? 'all correct' : `wrong for ${wrongBalances.map((user) => user.id).join(', ')}`),
    line('Analytics counted every finished job once', totals.finished === totals.counted,
      `${totals.counted} counted, ${totals.finished} finished`),
  ];
  if (finalEventsOf) {
    const toldOnce = ids.filter((id) => finalEventsOf(id) === 1).length;
    lines.push(line('Users saw each job finish exactly once', toldOnce === ids.length, `${toldOnce} of ${ids.length}`));
  }

  const sum = (list: typeof jobs, field: string) => list.reduce((total, job) => total + job[field], 0);
  return {
    passed: lines.every((one) => one.passed),
    lines,
    facts: {
      accepted: ids.length,
      completed: completed.length,
      failed: failed.length,
      creditsSpent: sum(completed, 'reserved'),
      creditsRefunded: sum(failed, 'refunded'),
      ranMoreThanOnce: jobs.filter((job) => job.attempt > 1).length,
    },
  };
}

const line = (name: string, passed: boolean, detail: string): CheckLine => ({ name, passed, detail });

/** How many of these jobs are finished, and has the projector caught up? */
export async function progressOf(ids: string[]) {
  const { rows: [row] } = await db.query(
    `select (select count(*)::int from jobs where id = any($1) and status in ('completed', 'failed')) as finished,
            (select count(*)::int from jobs where status in ('completed', 'failed'))
              = (select coalesce(sum(completed + failed), 0)::int from analytics_by_type) as analytics_ready`, [ids]);
  return { finished: row.finished as number, analyticsReady: row.analytics_ready as boolean };
}
