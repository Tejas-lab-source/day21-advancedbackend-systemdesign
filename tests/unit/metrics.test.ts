import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rate, sumOf, trafficOf } from '../../src/ops/systemState.ts';

const METRICS = `# HELP final_traffic_total x
final_traffic_total{from="api",to="redis"} 42
final_traffic_total{from="api",to="user"} 7
final_jobs_in_flight 3
`;

test('traffic lines are read from the Prometheus text', () => {
  assert.deepEqual(trafficOf(METRICS), [
    { from: 'api', to: 'redis', total: 42 }, { from: 'api', to: 'user', total: 7 },
  ]);
  assert.equal(sumOf(METRICS, 'final_jobs_in_flight'), 3);
});

test('rate per second, also after a service restart', () => {
  assert.equal(rate(10, 20, 2), 5);
  assert.equal(rate(100, 4, 2), 2); // the counter went back, so the service restarted
  assert.equal(rate(undefined, 500, 1), 0); // the first look has nothing to compare with
});
