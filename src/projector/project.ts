import { inTransaction } from '../shared/db.ts';
import type { JobEvent } from '../shared/types.ts';

/**
 * Adds one finished job to the analytics totals. Returns false if this event was counted before.
 * The event ID is saved in the same transaction as the totals, so a repeat can never count twice.
 */
export async function countEvent(event: JobEvent): Promise<boolean> {
  const completed = event.kind === 'job.completed' ? 1 : 0;
  const failed = 1 - completed;
  const credits = event.credits ?? 0;

  return inTransaction(async (tx) => {
    const first = await tx.query('insert into processed_events values ($1) on conflict do nothing', [event.eventId]);
    if (first.rowCount === 0) return false;

    await tx.query(
      `insert into analytics_by_type as total
         (type, completed, failed, credits_spent, credits_refunded, total_duration_ms)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (type) do update set
         completed = total.completed + excluded.completed,
         failed = total.failed + excluded.failed,
         credits_spent = total.credits_spent + excluded.credits_spent,
         credits_refunded = total.credits_refunded + excluded.credits_refunded,
         total_duration_ms = total.total_duration_ms + excluded.total_duration_ms`,
      [event.type, completed, failed, completed * credits, failed * credits, completed * (event.durationMs ?? 0)],
    );
    await tx.query(
      `insert into analytics_by_minute as total (minute, completed, failed)
       values (date_trunc('minute', $1::timestamptz), $2, $3)
       on conflict (minute) do update set
         completed = total.completed + excluded.completed, failed = total.failed + excluded.failed`,
      [event.at, completed, failed],
    );
    return true;
  });
}

export const isFinal = (event: JobEvent) => event.kind === 'job.completed' || event.kind === 'job.failed';
