import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.ts';
import { errorText, log } from './log.ts';
import { register } from './metrics.ts';

/** A small web server that every service has, with /health and /metrics. */
export function createServer(): FastifyInstance {
  const app = Fastify({ bodyLimit: 64 * 1024, forceCloseConnections: true });
  app.get('/health', async () => ({ status: 'ok', service: config.service }));
  app.get('/metrics', async (_request, reply) =>
    reply.type(register.contentType).send(await register.metrics()));
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) log(`ERROR ${request.method} ${request.url}: ${errorText(error)}`);
    // A user should not see database errors.
    reply.code(status).send({ error: status >= 500 ? 'Something went wrong, please try again' : error.message });
  });
  return app;
}

/** Starts the server, and runs `cleanup` when Docker asks the service to stop. */
export async function start(app: FastifyInstance, cleanup: () => Promise<void> | void = () => {}) {
  await app.listen({ port: config.port, host: '0.0.0.0' });
  log(`started on port ${config.port}`);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, async () => {
      log('stopping');
      await cleanup();
      await app.close();
      process.exit(0);
    });
  }
}
