import { randomUUID } from 'node:crypto';
import type { Tx } from './db.ts';
import type { Job, JobEvent, JobMessage } from './types.ts';

type EventDetails = Omit<JobEvent, 'eventId' | 'jobId' | 'userId' | 'type' | 'correlationId' | 'attempt' | 'at'>;

/** Builds an event about a job. */
export function jobEvent(job: Job, details: EventDetails): JobEvent {
  return {
    eventId: randomUUID(),
    jobId: job.id,
    userId: job.user_id,
    type: job.type,
    correlationId: job.correlation_id,
    attempt: job.attempt,
    at: new Date().toISOString(),
    ...details,
  };
}

// Both functions need a transaction (Tx) on purpose. The message is saved together with the data,
// so we can never save one and lose the other. The relay sends it a moment later.

export async function queueJobMessage(tx: Tx, message: JobMessage) {
  await tx.query(`insert into outbox (destination, payload) values ('rabbitmq', $1)`, [message]);
}

export async function queueJobEvent(tx: Tx, event: JobEvent) {
  await tx.query(`insert into outbox (destination, payload) values ('redis', $1)`, [event]);
}
