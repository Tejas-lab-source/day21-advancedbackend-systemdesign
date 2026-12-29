import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { forward, UpstreamPool } from '../../src/gateway/proxy.ts';
import { createServer } from '../../src/shared/service.ts';

test('healthy instances are used in turn, and a sick one comes last', () => {
  const pool = new UpstreamPool(['http://a', 'http://b']);
  assert.equal(pool.candidates()[0], 'http://a');
  assert.equal(pool.candidates()[0], 'http://b');
  pool.mark('http://a', false);
  assert.deepEqual(pool.candidates(), ['http://b', 'http://a']);
  assert.deepEqual(pool.candidates(), ['http://b', 'http://a']);
});

test('if one API is dead, the request goes to the other one, with the same headers', async () => {
  const alive = http.createServer((request, response) => {
    response.end(`key=${request.headers['idempotency-key']} user=${request.headers['x-user-id']}`);
  }).listen(0);
  const pool = new UpstreamPool([
    'http://127.0.0.1:9', // nothing listens here
    `http://127.0.0.1:${(alive.address() as AddressInfo).port}`,
  ]);
  const gateway = createServer();
  gateway.all('/api/*', (request, reply) =>
    forward(pool, request, reply, { 'x-user-id': 'alice', 'x-correlation-id': 'c-1' }));
  const address = await gateway.listen({ port: 0 });
  try {
    const response = await fetch(`${address}/api/jobs`, {
      headers: { 'idempotency-key': 'k-1', 'x-user-id': 'attacker' }, // a client must not choose its own user
    });
    assert.equal(await response.text(), 'key=k-1 user=alice');
    assert.equal(response.headers.get('x-correlation-id'), 'c-1');
    assert.equal(response.headers.get('x-user-id'), null);
  } finally {
    await gateway.close();
    alive.close();
  }
});

test('if every API is dead, the client gets 503', async () => {
  const gateway = createServer();
  gateway.all('/api/*', (request, reply) => forward(new UpstreamPool(['http://127.0.0.1:9']), request, reply, {}));
  const address = await gateway.listen({ port: 0 });
  try {
    assert.equal((await fetch(`${address}/api/jobs`)).status, 503);
  } finally {
    await gateway.close();
  }
});
