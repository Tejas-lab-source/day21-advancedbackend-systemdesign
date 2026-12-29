import type { ServerResponse } from 'node:http';
import { errorText, log, sleep } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';
import { EVENTS_STREAM, readEntries, type Redis } from '../shared/redis.ts';
import type { JobEvent } from '../shared/types.ts';

type Client = { userId: string; response: ServerResponse; lastId: string; waiting: Entry[] | null };
type Entry = { id: string; event: JobEvent };

/** Reads the Redis Stream once, and gives each event to the browsers of the right user (SSE). */
export class LiveFeed {
  private clients = new Set<Client>();
  private redis: Redis;
  private reader: Redis;
  private closed = false;

  constructor(redis: Redis) {
    this.redis = redis;
    this.reader = redis.duplicate() as Redis; // a blocking read needs its own connection
  }

  async start() {
    await this.reader.connect();
    const newest = await this.redis.xRevRange(EVENTS_STREAM, '+', '-', { COUNT: 1 });
    void this.readForever(newest?.[0]?.id ?? '0-0');
  }

  private async readForever(lastId: string) {
    while (!this.closed) {
      try {
        const reply = await this.reader.xRead({ key: EVENTS_STREAM, id: lastId }, { BLOCK: 5000, COUNT: 200 });
        for (const { id, message } of readEntries(reply)) {
          lastId = id;
          const entry = { id, event: JSON.parse(message.json) as JobEvent };
          for (const client of this.clients) this.deliver(client, entry);
        }
      } catch (error) {
        if (this.closed) return;
        log(`live feed: cannot read the stream (${errorText(error)})`);
        await sleep(1000); // then continue from the same ID, so nothing is skipped
      }
    }
  }

  /** Adds a browser. If it was connected before, it first gets the events it missed. */
  async add(userId: string, response: ServerResponse, lastEventId: string | undefined) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.write('retry: 1000\n\n'); // the browser reconnects after 1 second

    // While we read the missed events, new events wait. So the order stays right.
    const client: Client = { userId, response, lastId: lastEventId ?? '0-0', waiting: [] };
    this.clients.add(client);
    response.on('close', () => this.clients.delete(client));

    if (lastEventId && /^\d+-\d+$/.test(lastEventId)) {
      const missed = (await this.redis.xRange(EVENTS_STREAM, `(${lastEventId}`, '+')) ?? [];
      log(`${userId} is back after a lost connection, checking ${missed.length} newer event(s) in the stream`);
      for (const { id, message } of missed) this.write(client, { id, event: JSON.parse(message.json) });
    }
    const waiting = client.waiting ?? [];
    client.waiting = null;
    for (const entry of waiting) this.write(client, entry);
  }

  private deliver(client: Client, entry: Entry) {
    if (client.waiting) client.waiting.push(entry);
    else this.write(client, entry);
  }

  private write(client: Client, { id, event }: Entry) {
    if (event.userId !== client.userId || !isNewer(id, client.lastId)) return;
    client.lastId = id;
    client.response.write(`id: ${id}\ndata: ${JSON.stringify(event)}\n\n`);
    traffic.inc({ from: 'redis', to: 'api' });
    traffic.inc({ from: 'api', to: 'user' });
  }

  /** Ends all live connections. The browsers reconnect to another API instance. */
  close() {
    this.closed = true;
    this.reader.destroy();
    for (const client of this.clients) client.response.end();
  }
}

/** Stream IDs look like "1700000000000-3": milliseconds, then a counter. */
export function isNewer(a: string, b: string) {
  const [aMs, aSeq] = a.split('-').map(Number);
  const [bMs, bSeq] = b.split('-').map(Number);
  return aMs > bMs || (aMs === bMs && aSeq > bSeq);
}
