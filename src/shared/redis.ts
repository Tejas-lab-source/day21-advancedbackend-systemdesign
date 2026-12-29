import { createClient } from 'redis';
import { config } from './config.ts';
import { errorText, log } from './log.ts';
import type { JobEvent } from './types.ts';

export const EVENTS_STREAM = 'job-events';
const KEEP_EVENTS = 20_000; // old events are removed, so Redis memory stays small

export type Redis = ReturnType<typeof createRedis>;

/** A Redis client that reconnects by itself. */
export function createRedis() {
  const redis = createClient({
    url: config.redisUrl,
    disableOfflineQueue: true, // when Redis is down, fail now instead of waiting in memory
    socket: { reconnectStrategy: (tries) => Math.min(tries * 200, 2000) },
  });
  let down = false;
  redis.on('error', (error) => {
    if (!down) log(`Redis connection LOST: ${errorText(error)}`);
    down = true;
  });
  redis.on('ready', () => { down = false; });
  return redis;
}

/** Adds events to the end of the stream. */
export async function appendEvents(redis: Redis, events: JobEvent[]) {
  await Promise.all(events.map((event) =>
    redis.xAdd(EVENTS_STREAM, '*', { json: JSON.stringify(event) }, {
      TRIM: { strategy: 'MAXLEN', strategyModifier: '~', threshold: KEEP_EVENTS },
    })));
}

type StreamEntry = { id: string; message: Record<string, string> };

/** Redis answers with a list of streams. We always read only one. */
export function readEntries(reply: unknown): StreamEntry[] {
  return (reply as { messages: StreamEntry[] }[] | null)?.[0]?.messages ?? [];
}
