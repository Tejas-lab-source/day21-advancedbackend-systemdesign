import { useCallback, useEffect, useState } from 'react';
import { call } from './api.ts';
import { applyEvent, fromServer, mergeList, type LiveJob } from './jobState.ts';
import type { DemoState, Job, JobEvent, SystemState } from './types.ts';

/** The jobs and credits of one user, always up to date through one SSE connection. */
export function useLiveJobs(user: string) {
  const [jobs, setJobs] = useState<LiveJob[]>([]);
  const [credits, setCredits] = useState<number | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;
    setJobs([]);

    const loadCredits = () => call<{ credits: number }>('/api/me').then((me) => setCredits(me.credits), () => {});
    const loadAll = () => {
      void loadCredits();
      call<Job[]>('/api/jobs').then((fresh) => setJobs((current) => mergeList(current, fresh)), () => {});
    };

    const open = () => {
      source = new EventSource('/api/live');
      // Load the list after the stream is open. So nothing can happen between the two.
      source.onopen = () => { setConnected(true); loadAll(); };
      source.onmessage = (message) => {
        const event = JSON.parse(message.data) as JobEvent;
        if (event.kind === 'job.accepted') return loadAll(); // a new job, maybe from another tab
        if (event.kind !== 'job.progress') void loadCredits();
        setJobs((current) => current.map((job) => (job.id === event.jobId ? applyEvent(job, event) : job)));
      };
      source.onerror = () => {
        setConnected(false);
        // Normally the browser reconnects alone and sends Last-Event-ID. After an error page it gives up, so we help.
        if (source.readyState === EventSource.CLOSED && !closed) retry = setTimeout(open, 1000);
      };
    };
    open();
    return () => { closed = true; clearTimeout(retry); source.close(); };
  }, [user]);

  const addJob = useCallback((job: Job) =>
    setJobs((current) => (current.some((one) => one.id === job.id) ? current : [fromServer(job), ...current])), []);

  return { jobs, credits, connected, addJob };
}

/** The system map data, asked once per second. */
export function useSystem() {
  const [state, setState] = useState<{ system: SystemState; demo: DemoState } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    const load = async () => {
      await call<{ system: SystemState; demo: DemoState }>('/ops/state').then(setState, () => {});
      if (!closed) timer = setTimeout(load, 1000);
    };
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, []);
  return state;
}
