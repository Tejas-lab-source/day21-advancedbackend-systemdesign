import { config } from './config.ts';

/** One log line that tells the story. The correlation ID lets you follow one job through every service. */
export function log(message: string, correlationId?: string) {
  const time = new Date().toISOString().slice(11, 23);
  const id = correlationId ? `corr=${correlationId.slice(0, 8)}` : ' '.repeat(13);
  console.log(`[FINAL] ${time} ${config.service.padEnd(9)} ${id} | ${message}`);
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message || error.name : String(error);

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
