import { config } from '../shared/config.ts';
import { errorText, log, sleep } from '../shared/log.ts';
import { checkJobs, progressOf, type CheckReport } from './check.ts';
import { control, listContainers } from './docker.ts';
import { loadUsers, newLoadResult, sendLoad } from './load.ts';
import type { SystemWatcher } from './systemState.ts';
import { UserView } from './userView.ts';

type Step = { name: string; status: 'waiting' | 'running' | 'done'; detail: string };
export type DemoState = {
  running: boolean;
  steps: Step[];
  accepted: number;
  finished: number;
  total: number;
  seconds: number;
  report?: CheckReport;
  notes: string[];
  error?: string;
};

/** The failure demo: load, kill a worker, restart the broker, stop an API, then check every job. */
export class FailureDemo {
  state: DemoState = emptyState();
  private watcher: SystemWatcher;

  constructor(watcher: SystemWatcher) {
    this.watcher = watcher;
  }

  /** Starts in the background. The UI and scripts/demo.ts read `state` to follow it. */
  start(): boolean {
    if (this.state.running) return false;
    this.state = { ...emptyState(), running: true };
    const started = Date.now();
    const clock = setInterval(() => { this.state.seconds = Math.round((Date.now() - started) / 1000); }, 500);
    this.run()
      .catch((error) => {
        this.state.error = errorText(error);
        log(`DEMO stopped: ${this.state.error}`);
      })
      .finally(() => {
        clearInterval(clock);
        this.state.running = false;
      });
    return true;
  }

  private async run() {
    await healEverything();
    const users = new UserView();
    await Promise.all(loadUsers.map(({ user, apiKey }) => users.watch(user, apiKey)));
    const result = newLoadResult();
    const stopCounting = this.countProgress(result.accepted);

    try {
      log(`DEMO load starts: ${config.demoJobs} simulated jobs, ${config.demoJobsPerSecond} per second`);
      const load = sendLoad(config.demoJobs, config.demoJobsPerSecond, result);

      await this.step(0, async () => {
        await sleep(6000);
        return 'Jobs are arriving, workers are busy';
      });
      await this.step(1, async () => {
        const worker = this.busiestWorker();
        const inFlight = this.watcher.state.parts[worker]?.inFlight ?? 0;
        log(`DEMO killing ${worker} (SIGKILL) with about ${inFlight} job(s) in its hands`);
        await control(worker, 'kill');
        await sleep(4000);
        return `${worker} died with about ${inFlight} job(s) in its hands`;
      });
      await this.step(2, async () => {
        log('DEMO restarting RabbitMQ');
        const started = Date.now();
        await control('rabbitmq', 'restart');
        await sleep(2000); // the watcher looks once per second, so first let it see that the broker is away
        await this.waitUntil(() => this.watcher.state.parts.rabbitmq?.up === true, 60);
        const seconds = Math.round((Date.now() - started) / 1000);
        await sleep(3000);
        return `The broker was away for about ${seconds} s. New jobs waited in the outbox`;
      });
      await this.step(3, async () => {
        log('DEMO stopping api-1');
        await control('api-1', 'stop');
        await sleep(3000);
        return 'The gateway sends everything to api-2';
      });
      await this.step(4, async () => {
        await load;
        await this.waitUntil(async () => {
          const progress = await progressOf([...result.accepted.keys()]);
          return progress.finished === result.accepted.size && progress.analyticsReady;
        }, 180).catch(() => {}); // on a timeout, the check below shows exactly what is missing
        await sleep(1500); // time for the last live events to reach the users
        return `${result.requests} requests sent, ${result.retries} tried again, ${result.gaveUp} given up`;
      });
      await this.step(5, async () => {
        const report = await checkJobs(result.accepted, (jobId) => users.finalEventsOf(jobId));
        this.state.report = report;
        this.state.notes = [
          `${report.facts.ranMoreThanOnce} job(s) were started more than once. The user still saw one result.`,
          `Live connections were lost and opened again ${users.reconnects} time(s).`,
        ];
        for (const line of report.lines) log(`CHECK ${line.passed ? 'PASS' : 'FAIL'} ${line.name}: ${line.detail}`);
        log(`CHECK ${report.passed ? 'PASSED' : 'FAILED'}: ${report.facts.accepted} accepted = `
          + `${report.facts.completed} completed + ${report.facts.failed} failed and refunded`);
        return report.passed ? 'Passed' : 'Failed';
      });
    } finally {
      stopCounting();
      users.stop();
      await healEverything(); // leave the platform as we found it
    }
  }

  private async step(index: number, work: () => Promise<string>) {
    const step = this.state.steps[index];
    step.status = 'running';
    step.detail = await work();
    step.status = 'done';
  }

  private busiestWorker() {
    const workers = Object.entries(this.watcher.state.parts).filter(([name, part]) => name.startsWith('worker') && part.up);
    if (workers.length < 2) throw new Error('The demo needs at least two running workers');
    return workers.sort(([, a], [, b]) => (b.inFlight ?? 0) - (a.inFlight ?? 0))[0][0];
  }

  private countProgress(accepted: Map<string, string>) {
    const timer = setInterval(async () => {
      this.state.accepted = accepted.size;
      this.state.finished = await progressOf([...accepted.keys()]).then((progress) => progress.finished, () => this.state.finished);
    }, 500);
    return () => clearInterval(timer);
  }

  private async waitUntil(isTrue: () => boolean | Promise<boolean>, seconds: number) {
    for (let waited = 0; waited < seconds; waited += 0.5) {
      if (await isTrue()) return;
      await sleep(500);
    }
    throw new Error(`Waited ${seconds} s, but it did not happen`);
  }
}

/** Starts every container of the platform that is not running. */
export async function healEverything() {
  const stopped = (await listContainers()).filter((one) => !one.running);
  await Promise.all(stopped.map((one) => control(one.service, 'start')));
  if (stopped.length > 0) {
    log(`started again: ${stopped.map((one) => one.service).join(', ')}`);
    await sleep(3000);
  }
}

function emptyState(): DemoState {
  const names = [
    'Send load', 'Kill a worker', 'Restart RabbitMQ', 'Stop one API instance', 'Wait for all jobs', 'Check every job',
  ];
  return {
    running: false,
    steps: names.map((name) => ({ name, status: 'waiting', detail: '' })),
    accepted: 0, finished: 0, total: config.demoJobs, seconds: 0, notes: [],
  };
}
