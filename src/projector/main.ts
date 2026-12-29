// Reads job events and keeps the analytics tables ready. The page then needs no slow query.
import { config } from '../shared/config.ts';
import { prepareDatabase } from '../shared/db.ts';
import { errorText, log, sleep } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';
import { createRedis, EVENTS_STREAM, readEntries } from '../shared/redis.ts';
import { createServer, start } from '../shared/service.ts';
import { saveSpan } from '../shared/trace.ts';
import type { JobEvent } from '../shared/types.ts';
import { countEvent, isFinal } from './project.ts';

const GROUP = 'analytics';

await prepareDatabase();
const redis = createRedis();
await redis.connect();
const reader = createRedis(); // a blocking read needs its own connection
await reader.connect();

async function readForever() {
  // First "0": events we took before a crash but never confirmed. Then ">": new events.
  let from: '0' | '>' = '0';
  for (;;) {
    try {
      // The group remembers our position in Redis. Creating it again gives an error, and that is fine.
      await redis.xGroupCreate(EVENTS_STREAM, GROUP, '0', { MKSTREAM: true }).catch(() => {});
      const reply = await reader.xReadGroup(GROUP, config.service, { key: EVENTS_STREAM, id: from }, { BLOCK: 5000, COUNT: 100 });
      const entries = readEntries(reply);
      if (from === '0' && entries.length === 0) from = '>';
      for (const { id, message } of entries) {
        const event = JSON.parse(message.json) as JobEvent;
        const started = Date.now();
        if (isFinal(event)) {
          const isNew = await countEvent(event);
          if (isNew) saveSpan(redis, event.correlationId, 'update analytics', started);
          log(isNew ? `counted ${event.kind} in analytics` : 'event seen before, not counted again', event.correlationId);
        }
        traffic.inc({ from: 'redis', to: 'projector' });
        await redis.xAck(EVENTS_STREAM, GROUP, id); // after the commit, so a crash means "again", never "lost"
      }
    } catch (error) {
      log(`cannot read events (${errorText(error)}), trying again`);
      from = '0';
      await sleep(1000);
    }
  }
}

void readForever();
await start(createServer());
