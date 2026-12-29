// All settings in one place. Every value has a default that works on a laptop.
const env = process.env;
const number = (name: string, fallback: number) => Number(env[name] ?? fallback);

export const config = {
  service: env.SERVICE_NAME ?? 'local',
  port: number('PORT', 3000),

  databaseUrl: env.DATABASE_URL ?? 'postgres://demo:local-demo-only@localhost:5432/platform',
  rabbitUrl: env.RABBITMQ_URL ?? 'amqp://demo:local-demo-only@localhost:5672',
  redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',

  // Gateway. The keys are demo keys for simulated users, not real secrets.
  apiUrls: (env.API_URLS ?? 'http://localhost:3001').split(','),
  opsUrl: env.OPS_URL ?? 'http://localhost:3002',
  apiKeys: env.API_KEYS ?? 'alice=demo-key-alice,bob=demo-key-bob,load-1=demo-key-load-1,load-2=demo-key-load-2,load-3=demo-key-load-3',
  rateLimitPerSecond: number('RATE_LIMIT_PER_SECOND', 10),
  rateLimitBurst: number('RATE_LIMIT_BURST', 20),

  // Worker
  workerConcurrency: number('WORKER_CONCURRENCY', 4), // jobs one worker runs at the same time
  maxAttempts: number('MAX_ATTEMPTS', 5), // how often a job may be picked up before we give up

  // Model: "fake" needs no key. "openai-compatible" works with Ollama and many hosted APIs.
  modelProvider: env.MODEL_PROVIDER ?? 'fake',
  fakeModelMs: number('FAKE_MODEL_MS', 2500),
  modelUrl: env.MODEL_URL ?? 'http://host.docker.internal:11434/v1',
  modelName: env.MODEL_NAME ?? '',
  modelApiKey: env.MODEL_API_KEY ?? '',

  // Ops (demo tools)
  gatewayUrl: env.GATEWAY_URL ?? 'http://localhost:8021',
  composeProject: env.COMPOSE_PROJECT ?? 'day21-ai-platform',
  demoJobs: number('DEMO_JOBS', 120),
  demoJobsPerSecond: number('DEMO_JOBS_PER_SECOND', 5),
};

/** "alice=key1,bob=key2" -> a map from API key to user. */
export function parseApiKeys(text: string): Map<string, string> {
  return new Map(text.split(',').map((pair) => {
    const [user, key] = pair.split('=');
    return [key.trim(), user.trim()];
  }));
}
