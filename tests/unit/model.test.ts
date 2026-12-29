import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { config } from '../../src/shared/config.ts';
import { FAIL_MARKER, fakeAnswer, runModel } from '../../src/worker/model.ts';

config.fakeModelMs = 20;

test('the fake model gives a fixed answer and says it is simulated', () => {
  assert.match(fakeAnswer('classify', 'The server puts code in the database.'), /Technology.*simulated/);
  assert.match(fakeAnswer('summarise', 'One. Two. Three.'), /simulated.*One\. Two\.$/);
});

test('progress goes up to 100', async () => {
  const seen: number[] = [];
  await runModel('report', 'Some text.', (percent) => seen.push(percent));
  assert.deepEqual(seen, [20, 40, 60, 80, 100]);
});

test('a failing model is tried 3 times, then the error comes out', async () => {
  let calls = 0;
  await assert.rejects(runModel('report', FAIL_MARKER, () => { calls++; }), /Simulated model error/);
  assert.equal(calls, 3);
});

test('a real model API is called, and a short problem is repaired by trying again', async () => {
  let calls = 0;
  const server = http.createServer((_request, response) => {
    calls++;
    response.statusCode = calls === 1 ? 500 : 200;
    response.end(JSON.stringify({ choices: [{ message: { content: 'Hello from the model' } }] }));
  }).listen(0);
  config.modelProvider = 'openai-compatible';
  config.modelUrl = `http://localhost:${(server.address() as AddressInfo).port}/v1`;
  try {
    assert.equal(await runModel('summarise', 'text', () => {}), 'Hello from the model');
    assert.equal(calls, 2);
  } finally {
    config.modelProvider = 'fake';
    server.close();
  }
});
