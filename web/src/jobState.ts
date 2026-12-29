import type { Job, JobEvent } from '../../src/shared/types.ts';

/** A job as the page shows it: the saved job plus the live progress. */
export type LiveJob = Omit<Job, 'created_at' | 'finished_at'> & {
  created_at: string;
  progress: number;
  step: string;
};

export const fromServer = (job: Job): LiveJob => ({
  ...job,
  created_at: String(job.created_at),
  progress: job.status === 'completed' ? 100 : 0,
  step: job.status === 'queued' ? 'Waiting in the queue' : '',
});

/** Adds a live event to a job. Events can repeat or come late, so an old event must never undo a newer one. */
export function applyEvent(job: LiveJob, event: JobEvent): LiveJob {
  const isFinished = job.status === 'completed' || job.status === 'failed';
  if (isFinished || event.attempt < job.attempt) return job;

  const next = { ...job, attempt: event.attempt, worker: event.worker ?? job.worker };
  const restarted = event.attempt > job.attempt; // another worker started again from the beginning
  switch (event.kind) {
    case 'credits.reserved':
      return { ...next, status: 'running', progress: restarted ? 0 : job.progress, step: job.step || 'Credits reserved' };
    case 'job.progress': {
      const progress = restarted ? event.progress! : Math.max(job.progress, event.progress!);
      return { ...next, status: 'running', progress, step: event.step ?? job.step };
    }
    case 'job.completed':
      return { ...next, status: 'completed', progress: 100, result: event.result ?? null };
    case 'job.failed':
      return { ...next, status: 'failed', error: event.error ?? null };
    default:
      return job;
  }
}

/** Keeps live progress when the list is loaded again. */
export function mergeList(current: LiveJob[], fresh: Job[]): LiveJob[] {
  return fresh.map((job) => {
    const known = current.find((one) => one.id === job.id);
    const isRunning = job.status === 'queued' || job.status === 'running';
    return known && isRunning && known.attempt >= job.attempt ? known : fromServer(job);
  });
}
