import { inTransaction } from '../shared/db.ts';
import { errorText, log, sleep } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';
import { JobPublisher } from '../shared/rabbit.ts';
import { appendEvents, type Redis } from '../shared/redis.ts';
import { saveSpan } from '../shared/trace.ts';
import type { JobEvent, JobMessage } from '../shared/types.ts';

type Row = { id: string; payload: unknown; created_at: Date };

/**
 * Sends the next waiting messages. "skip locked" lets both API instances do this at the same time
 * without taking the same rows.
 * If we crash after sending but before the commit, the rows are sent again. That is why it is
 * "at least once", and why every reader must be safe to repeat.
 */
export async function relayBatch(destination: 'rabbitmq' | 'redis', sendAll: (rows: Row[]) => Promise<void>) {
  return inTransaction(async (tx) => {
    const { rows } = await tx.query<Row>(
      `select id, payload, created_at from outbox
       where destination = $1 and sent_at is null
       order by id limit 100 for update skip locked`,
      [destination],
    );
    if (rows.length === 0) return 0;
    await sendAll(rows);
    await tx.query('update outbox set sent_at = now() where id = any($1)', [rows.map((row) => row.id)]);
    return rows.length;
  });
}

/** Runs forever. Two separate loops, so a broken RabbitMQ does not stop live events. */
export async function startRelay(redis: Redis) {
  const publisher = new JobPublisher();
  await publisher.connect();

  void loop('RabbitMQ', () => relayBatch('rabbitmq', async (rows) => {
    const messages = rows.map((row) => row.payload as JobMessage);
    await publisher.publish(messages);
    traffic.inc({ from: 'api', to: 'rabbitmq' }, rows.length);
    for (const row of rows) {
      const { jobId, correlationId } = row.payload as JobMessage;
      saveSpan(redis, correlationId, 'outbox to RabbitMQ', row.created_at.getTime());
      log(`outbox -> RabbitMQ job ${jobId.slice(0, 8)}`, correlationId);
    }
  }));

  void loop('Redis Stream', () => relayBatch('redis', async (rows) => {
    await appendEvents(redis, rows.map((row) => row.payload as JobEvent));
    traffic.inc({ from: 'api', to: 'redis' }, rows.length);
  }));
}

async function loop(target: string, relay: () => Promise<number>) {
  let failing = false;
  for (;;) {
    try {
      const sent = await relay();
      if (failing && sent > 0) {
        log(`outbox: ${target} is back, sent ${sent} waiting message(s)`);
        failing = false;
      }
      if (sent === 0) await sleep(100);
    } catch (error) {
      if (!failing) log(`outbox: sending to ${target} is paused (${errorText(error)}). Messages wait safely in PostgreSQL`);
      failing = true;
      await sleep(500);
    }
  }
}
