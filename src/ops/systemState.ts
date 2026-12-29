import type { Channel } from 'amqplib';
import { config } from '../shared/config.ts';
import { db } from '../shared/db.ts';
import { errorText, log, sleep } from '../shared/log.ts';
import { connectRabbit, JOBS_QUEUE, JOBS_QUEUE_OPTIONS } from '../shared/rabbit.ts';
import { EVENTS_STREAM, type Redis } from '../shared/redis.ts';
import { listContainers } from './docker.ts';

export type Traffic = { from: string; to: string; perSecond: number };
export type SystemState = {
  parts: Record<string, { up: boolean; inFlight?: number }>;
  traffic: Traffic[];
  queueDepth: number | null; // null: RabbitMQ does not answer, so we do not know
  outboxWaiting: number | null;
  projectorLag: number | null;
};

const SERVICES = ['gateway', 'api-1', 'api-2', 'worker-1', 'worker-2', 'worker-3', 'projector'];

/** Looks at every part once per second. A very small version of what Prometheus does. */
export class SystemWatcher {
  state: SystemState = { parts: {}, traffic: [], queueDepth: null, outboxWaiting: null, projectorLag: null };
  brokerAwayMs = 0; // how long RabbitMQ was away the last time
  private brokerLostAt = 0;
  private channel: Channel | undefined;
  private redis: Redis;
  private lastCounters = new Map<string, number>();
  private lastLook = Date.now();

  constructor(redis: Redis) {
    this.redis = redis;
  }

  async start() {
    await connectRabbit(async (connection) => {
      const channel = await connection.createChannel();
      channel.on('error', () => {});
      channel.on('close', () => {
        this.channel = undefined;
        this.brokerLostAt = Date.now();
      });
      await channel.assertQueue(JOBS_QUEUE, JOBS_QUEUE_OPTIONS);
      if (this.brokerLostAt) this.brokerAwayMs = Date.now() - this.brokerLostAt;
      this.channel = channel;
    });
    await this.look();
    void this.watch();
  }

  private async watch() {
    for (;;) {
      await sleep(1000);
      await this.look().catch((error) => log(`watcher: ${errorText(error)}`));
    }
  }

  private async look() {
    const containers = await listContainers();
    const parts: SystemState['parts'] = {};
    const traffic: Traffic[] = [];
    const seconds = (Date.now() - this.lastLook) / 1000;
    this.lastLook = Date.now();

    await Promise.all(SERVICES
      .filter((service) => containers.some((one) => one.service === service)) // the lite profile has fewer workers
      .map(async (service) => {
        // Do not ask a stopped container. Looking up its name can hang for seconds.
        const isRunning = containers.some((one) => one.service === service && one.running);
        const metrics = isRunning ? await readMetrics(service) : null;
        parts[service] = { up: metrics !== null };
        if (!metrics) return;
        if (service.startsWith('worker')) parts[service].inFlight = sumOf(metrics, 'final_jobs_in_flight');
        for (const { from, to, total } of trafficOf(metrics)) {
          const line = { from: nameIn(service, from), to: nameIn(service, to) };
          const key = `${service}|${from}|${to}`;
          traffic.push({ ...line, perSecond: rate(this.lastCounters.get(key), total, seconds) });
          this.lastCounters.set(key, total);
        }
      }));

    const queueDepth = await limitTime(this.channel?.checkQueue(JOBS_QUEUE).then((queue) => queue.messageCount));
    const outboxWaiting = await limitTime(
      db.query('select count(*)::int as waiting from outbox where sent_at is null').then(({ rows }) => rows[0].waiting as number));
    const projectorLag = await limitTime(this.redis.xInfoGroups(EVENTS_STREAM)
      .then((groups) => Number((groups as { name: string; lag?: number }[]).find((one) => one.name === 'analytics')?.lag ?? 0)));

    parts.rabbitmq = { up: queueDepth !== null };
    parts.postgres = { up: outboxWaiting !== null };
    parts.redis = { up: projectorLag !== null };
    this.state = { parts, traffic, queueDepth, outboxWaiting, projectorLag };
  }
}

/** In the code an API calls itself "api". On the map we want "api-1" or "api-2". */
const nameIn = (service: string, name: string) => (name === 'api' ? service : name);

async function readMetrics(service: string): Promise<string | null> {
  try {
    const response = await fetch(`http://${service}:${config.port}/metrics`, { signal: AbortSignal.timeout(800) });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

/** Reads lines like: final_traffic_total{from="api",to="redis"} 42 */
export function trafficOf(metrics: string) {
  return [...metrics.matchAll(/^final_traffic_total\{from="([^"]+)",to="([^"]+)"\} (\S+)$/gm)]
    .map(([, from, to, total]) => ({ from, to, total: Number(total) }));
}

export function sumOf(metrics: string, name: string) {
  return [...metrics.matchAll(new RegExp(`^${name}(?:\\{[^}]*\\})? (\\S+)$`, 'gm'))]
    .reduce((sum, [, value]) => sum + Number(value), 0);
}

/** Counters only go up. If one went down, the service restarted, so count from zero. */
export function rate(before: number | undefined, now: number, seconds: number) {
  if (before === undefined) return 0;
  const added = now >= before ? now - before : now;
  return Math.round((added / seconds) * 10) / 10;
}

/** Gives null when a part does not answer in time. A dead part must not stop the whole map. */
async function limitTime<T>(work: Promise<T> | undefined): Promise<T | null> {
  if (!work) return null;
  const timeout = new Promise<null>((resolve) => setTimeout(resolve, 800, null).unref());
  return Promise.race([work.catch(() => null), timeout]);
}
