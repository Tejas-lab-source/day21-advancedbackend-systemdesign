import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblem } from '../../src/api/jobs.ts';
import { isNewer } from '../../src/api/liveFeed.ts';
import { parseApiKeys } from '../../src/shared/config.ts';

test('a correct request has no problem', () => {
  assert.equal(findProblem({ type: 'classify', input: 'hello' }, 'key-12345'), undefined);
});

test('wrong requests get a clear message', () => {
  assert.match(findProblem({ type: 'classify', input: 'hello' }, undefined)!, /Idempotency-Key/);
  assert.match(findProblem({ type: 'paint', input: 'hello' }, 'key-12345')!, /type/);
  assert.match(findProblem({ type: 'classify', input: '  ' }, 'key-12345')!, /input/);
  assert.match(findProblem(undefined, 'key-12345')!, /type/);
});

test('stream IDs are compared as numbers, not as text', () => {
  assert.equal(isNewer('1000-10', '1000-9'), true);
  assert.equal(isNewer('999-0', '1000-0'), false);
  assert.equal(isNewer('1000-1', '1000-1'), false);
});

test('API keys are read from the settings text', () => {
  assert.equal(parseApiKeys('alice=k1, bob=k2').get('k2'), 'bob');
});
