import { config } from './config.ts';
import type { Redis } from './redis.ts';

/** One timed step in the life of a job. All spans of one job share its correlation ID. */
export type Span = { service: string; name: string; start: number; end: number };

const traceKey = (correlationId: string) => `trace:${correlationId}`;

/** Saves a span. Tracing must never break or slow a job, so errors are ignored and nobody waits for it. */
export function saveSpan(redis: Redis, correlationId: string, name: string, start: number, end = Date.now()) {
  const span: Span = { service: config.service, name, start, end };
  redis.multi()
    .rPush(traceKey(correlationId), JSON.stringify(span))
    .expire(traceKey(correlationId), 3600)
    .exec()
    .catch(() => {});
}

/** Runs `work` and saves how long it took. */
export async function traced<T>(redis: Redis, correlationId: string, name: string, work: () => Promise<T>) {
  const start = Date.now();
  try {
    const result = await work();
    saveSpan(redis, correlationId, name, start);
    return result;
  } catch (error) {
    saveSpan(redis, correlationId, `${name} (failed)`, start);
    throw error;
  }
}

export async function readTrace(redis: Redis, correlationId: string): Promise<Span[]> {
  const spans = await redis.lRange(traceKey(correlationId), 0, -1);
  return spans.map((text) => JSON.parse(text) as Span).sort((a, b) => a.start - b.start);
}
