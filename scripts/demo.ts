// Runs the failure demo from the terminal, and exits with 1 if the check fails (used in CI too).
import type { DemoState } from '../src/ops/failureDemo.ts';

const base = process.env.PLATFORM_URL ?? 'http://localhost:8021';
const started = await fetch(`${base}/ops/demo`, { method: 'POST', headers: { 'x-demo-control': 'yes' } });
if (!started.ok) {
  console.error('Could not start the demo:', await started.text());
  process.exit(1);
}

const shown = new Set<string>();
for (;;) {
  await new Promise((done) => setTimeout(done, 1000));
  const response = await fetch(`${base}/ops/state`);
  const { demo } = (await response.json()) as { demo: DemoState };
  for (const step of demo.steps) {
    if (step.status !== 'done' || shown.has(step.name)) continue;
    shown.add(step.name);
    console.log(`${String(demo.seconds).padStart(3)} s  ${step.name}: ${step.detail}`);
  }
  if (demo.running) continue;

  if (demo.error) console.error(`The demo stopped: ${demo.error}`);
  for (const line of demo.report?.lines ?? []) console.log(`       ${line.passed ? 'PASS' : 'FAIL'}  ${line.name} (${line.detail})`);
  for (const note of demo.notes) console.log(`       ${note}`);
  const passed = demo.report?.passed === true;
  console.log(passed ? 'PASSED' : 'FAILED');
  process.exit(passed ? 0 : 1);
}
