import { Resolver } from 'node:dns';
import http from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { errorText, log, sleep } from '../shared/log.ts';
import { traffic } from '../shared/metrics.ts';

// Asking for the name of a stopped container can hang for many seconds. Normally Node.js looks up names with
// only 4 threads, so a few hanging questions about api-1 would also block the healthy api-2.
// This resolver uses no threads and gives up after half a second.
const resolver = new Resolver({ timeout: 500, tries: 1 });
const agent = new http.Agent({
  keepAlive: true,
  lookup: (name, options, done) => resolver.resolve4(name, (error, ips = []) =>
    options.all ? done(error, ips.map((address) => ({ address, family: 4 }))) : done(error, ips[0], 4)),
});

/** A list of API instances. Knows which ones are healthy and gives them out in turn. */
export class UpstreamPool {
  readonly urls: string[];
  private healthy: Set<string>;
  private turn = 0;

  constructor(urls: string[]) {
    this.urls = urls;
    this.healthy = new Set(urls);
  }

  /** Healthy instances first, starting with the next one in turn. Sick ones are the last hope. */
  candidates(): string[] {
    const start = this.turn++ % this.urls.length;
    const inTurn = [...this.urls.slice(start), ...this.urls.slice(0, start)];
    return [
      ...inTurn.filter((url) => this.healthy.has(url)),
      ...inTurn.filter((url) => !this.healthy.has(url)),
    ];
  }

  mark(url: string, isHealthy: boolean) {
    if (this.healthy.has(url) === isHealthy) return;
    if (isHealthy) this.healthy.add(url); else this.healthy.delete(url);
    log(`${nameOf(url)} is ${isHealthy ? 'healthy again' : 'DOWN, sending traffic to the others'}`);
  }

  /** Asks every instance once per second if it is alive. */
  async watch() {
    for (;;) {
      await Promise.all(this.urls.map(async (url) => {
        this.mark(url, await isAlive(url));
      }));
      await sleep(1000);
    }
  }
}

function isAlive(url: string) {
  return new Promise<boolean>((resolve) => {
    http.get(`${url}/health`, { agent, signal: AbortSignal.timeout(900) }, (answer) => {
      answer.resume();
      resolve(answer.statusCode === 200);
    }).on('error', () => resolve(false));
  });
}

const nameOf = (url: string) => new URL(url).hostname;

/** Sends the request to one instance. Resolves when the answer starts. */
function send(url: string, request: FastifyRequest, reply: FastifyReply, headers: http.OutgoingHttpHeaders) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const outgoing = http.request(url + request.url, { method: request.method, headers, agent });
    const tooSlow = setTimeout(() => outgoing.destroy(new Error('no answer in 10 s')), 10_000);
    outgoing.on('response', resolve);
    outgoing.on('error', reject);
    outgoing.on('socket', (socket) => {
      if (!socket.connecting) return; // an old connection, used again
      const noConnection = setTimeout(() => outgoing.destroy(new Error('no connection in 1 s')), 1000);
      socket.once('connect', () => clearTimeout(noConnection));
      outgoing.once('close', () => clearTimeout(noConnection));
    });
    outgoing.on('close', () => clearTimeout(tooSlow));
    outgoing.on('response', () => clearTimeout(tooSlow)); // a live stream may stay open for hours
    // If the browser goes away, stop the request behind it too.
    reply.raw.once('close', () => { if (!reply.raw.writableFinished) outgoing.destroy(); });
    outgoing.end(request.body as Buffer | undefined);
  });
}

/**
 * Forwards a request. If an instance does not answer, tries the next one.
 * Repeating a POST is safe only because the API requires an Idempotency-Key.
 */
export async function forward(
  pool: UpstreamPool, request: FastifyRequest, reply: FastifyReply, extra: Record<string, string>,
) {
  const headers: http.OutgoingHttpHeaders = { ...extra };
  const correlationId = extra['x-correlation-id'];
  const replyHeaders = correlationId ? { 'x-correlation-id': correlationId } : {};
  for (const name of ['content-type', 'idempotency-key', 'last-event-id', 'accept', 'x-demo-control']) {
    if (request.headers[name]) headers[name] = request.headers[name];
  }
  if (request.body) headers['content-length'] = (request.body as Buffer).length;

  for (const url of pool.candidates()) {
    try {
      const answer = await send(url, request, reply, headers);
      traffic.inc({ from: 'gateway', to: nameOf(url) });
      reply.hijack(); // from here we write the answer ourselves, piece by piece (needed for SSE)
      // These headers belong to the connection behind us, not to the one with the browser.
      const { connection: ___, 'keep-alive': _, 'transfer-encoding': __, ...answerHeaders } = answer.headers;
      reply.raw.writeHead(answer.statusCode ?? 502, { ...answerHeaders, ...replyHeaders });
      answer.pipe(reply.raw);
      // The instance died in the middle of an answer: close, so the browser reconnects.
      answer.on('error', () => reply.raw.destroy());
      return;
    } catch (error) {
      if (request.raw.socket.destroyed) return;
      pool.mark(url, false);
      log(`${request.method} ${request.url} failed on ${nameOf(url)} (${errorText(error)}), trying the next one`, correlationId);
    }
  }
  reply.code(503).send({ error: 'No API instance is available. Please try again.' });
}
