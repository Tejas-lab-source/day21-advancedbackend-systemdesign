import { randomUUID } from 'node:crypto';
import { config, parseApiKeys } from '../shared/config.ts';
import { log, sleep } from '../shared/log.ts';
import { JOB_TYPES } from '../shared/types.ts';
import { FAIL_MARKER } from '../worker/model.ts';

// SIMULATED users that send real requests through the gateway, like any other client.

export const loadUsers = [...parseApiKeys(config.apiKeys)]
  .filter(([, user]) => user.startsWith('load-'))
  .map(([apiKey, user]) => ({ user, apiKey }));

const TEXTS = [
  'The team won the match with a late goal. The players and the fans were very happy.',
  'The server puts every job in a queue. A worker saves the result in the database. The API stays fast.',
  'The company changed its price. More customers came and sales went up. The market noticed it.',
  'Good sleep and regular exercise help your health. Ask a doctor before you change your food.',
];

export type LoadResult = { accepted: Map<string, string>; requests: number; retries: number; gaveUp: number };

/**
 * Sends `total` jobs at a steady speed. Every 8th job is made to fail, so we also see refunds.
 * Every 10th request is sent twice, like a user who double-clicks.
 */
export async function sendLoad(total: number, perSecond: number, result: LoadResult = newLoadResult()) {
  const sending: Promise<void>[] = [];
  for (let n = 1; n <= total; n++) {
    const key = randomUUID();
    const copies = n % 10 === 0 ? 2 : 1;
    for (let copy = 0; copy < copies; copy++) sending.push(sendOne(n, key, result));
    await sleep(1000 / perSecond);
  }
  await Promise.all(sending);
  return result;
}

export const newLoadResult = (): LoadResult => ({ accepted: new Map(), requests: 0, retries: 0, gaveUp: 0 });

async function sendOne(n: number, idempotencyKey: string, result: LoadResult) {
  const { apiKey } = loadUsers[n % loadUsers.length];
  const body = JSON.stringify({
    type: JOB_TYPES[n % JOB_TYPES.length],
    input: TEXTS[n % TEXTS.length] + (n % 8 === 0 ? ` ${FAIL_MARKER}` : ''),
  });
  for (let attempt = 1; attempt <= 10; attempt++) {
    result.requests++;
    const response = await fetch(`${config.gatewayUrl}/api/jobs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'idempotency-key': idempotencyKey,
      },
      body,
      signal: AbortSignal.timeout(12_000),
    }).catch(() => undefined);
    if (response?.status === 202) {
      const job = (await response.json()) as { id: string };
      result.accepted.set(job.id, idempotencyKey);
      return;
    }
    // No answer, too fast, or a server error. Trying again is safe because the key stays the same.
    result.retries++;
    await sleep(300 * attempt);
  }
  result.gaveUp++; // never accepted, so the platform promised nothing
  log(`load: gave up on request ${n}`);
}
