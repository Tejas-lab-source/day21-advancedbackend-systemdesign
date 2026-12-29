import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JobEvent } from '../../src/shared/types.ts';
import { applyEvent, mergeList, type LiveJob } from '../../web/src/jobState.ts';

const job = { id: 'j', status: 'running', attempt: 1, progress: 40, step: 'a', worker: 'worker-1' } as LiveJob;
const event = (details: Partial<JobEvent>) => ({ jobId: 'j', attempt: 1, ...details }) as JobEvent;

test('a late or repeated event never moves a job backwards', () => {
  assert.equal(applyEvent(job, event({ kind: 'job.progress', progress: 20 })).progress, 40);
  const done = applyEvent(job, event({ kind: 'job.completed', result: 'ok' }));
  assert.equal(applyEvent(done, event({ kind: 'credits.reserved' })).status, 'completed');
});

test('a new attempt starts from its own progress, and old attempts are ignored', () => {
  const second = applyEvent(job, event({ kind: 'job.progress', progress: 20, attempt: 2, worker: 'worker-2' }));
  assert.equal(second.progress, 20);
  assert.equal(second.worker, 'worker-2');
  assert.equal(applyEvent(second, event({ kind: 'job.progress', progress: 80, attempt: 1 })).progress, 20);
});

test('loading the list again keeps live progress but accepts a finished job', () => {
  assert.equal(mergeList([job], [{ ...job, status: 'running' } as never])[0].progress, 40);
  assert.equal(mergeList([job], [{ ...job, status: 'completed' } as never])[0].progress, 100);
});
