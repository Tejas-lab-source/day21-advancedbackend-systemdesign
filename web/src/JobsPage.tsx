import { useEffect, useState } from 'react';
import { call, post } from './api.ts';
import { useLiveJobs } from './hooks.ts';
import type { LiveJob } from './jobState.ts';
import type { Job, JobType, Span } from './types.ts';

const TYPES: { type: JobType; label: string; cost: number }[] = [
  { type: 'summarise', label: 'Summarise', cost: 2 },
  { type: 'classify', label: 'Classify', cost: 1 },
  { type: 'report', label: 'Report', cost: 5 },
];
const SAMPLE = 'The server puts every job in a queue. A worker takes the job and saves the result in the database. '
  + 'If the worker dies, the queue gives the job to another worker.';
const FAIL_MARKER = '[simulate-failure]';

export function JobsPage({ user }: { user: string }) {
  const { jobs, credits, connected, addJob } = useLiveJobs(user);
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <div className="jobs-page">
      <section className="card">
        <div className="tiles">
          <div className="tile"><span>Credits of {user}</span><strong>{credits ?? '–'}</strong></div>
          <div className="tile">
            <span>Live connection</span>
            <strong className={connected ? 'good' : 'bad'}>{connected ? '✓ On' : '↻ Reconnecting'}</strong>
          </div>
        </div>
        <JobForm onAccepted={addJob} />
      </section>
      <section className="card job-list">
        <h2>Jobs</h2>
        {jobs.length === 0 && <p className="muted">No jobs yet. Send one on the left.</p>}
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} open={selected === job.id}
            onClick={() => setSelected(selected === job.id ? null : job.id)} />
        ))}
      </section>
    </div>
  );
}

function JobForm({ onAccepted }: { onAccepted: (job: Job) => void }) {
  const [type, setType] = useState<JobType>('summarise');
  const [input, setInput] = useState(SAMPLE);
  const [fail, setFail] = useState(false);
  const [twice, setTwice] = useState(false);
  const [message, setMessage] = useState('');

  async function submit() {
    // One key per click on "Send job". Both copies of a double send share it.
    const key = crypto.randomUUID();
    const send = () => post<Job>('/api/jobs',
      { type, input: fail ? `${input} ${FAIL_MARKER}` : input }, { 'idempotency-key': key });
    try {
      const answers = await Promise.all(twice ? [send(), send()] : [send()]);
      onAccepted(answers[0]);
      setMessage(twice
        ? `Sent 2 requests with the same key. Different jobs created: ${new Set(answers.map((job) => job.id)).size}`
        : 'Accepted');
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  return (
    <>
      <h2>New AI job</h2>
      <div className="choices" role="group" aria-label="Job type">
        {TYPES.map((one) => (
          <button key={one.type} aria-pressed={type === one.type} onClick={() => setType(one.type)}>
            {one.label}<small>{one.cost} credit{one.cost > 1 ? 's' : ''}</small>
          </button>
        ))}
      </div>
      <textarea aria-label="Text" rows={6} value={input} onChange={(event) => setInput(event.target.value)} />
      <label><input type="checkbox" checked={fail} onChange={(event) => setFail(event.target.checked)} /> Make the model fail (shows the refund)</label>
      <label><input type="checkbox" checked={twice} onChange={(event) => setTwice(event.target.checked)} /> Send the request twice (shows idempotency)</label>
      <button className="primary" onClick={submit}>Send job</button>
      <p className="muted" role="status">{message}</p>
    </>
  );
}

const STATUS_TEXT = { queued: '… Queued', running: '▶ Running', completed: '✓ Completed', failed: '✕ Failed' };

function JobRow({ job, open, onClick }: { job: LiveJob; open: boolean; onClick: () => void }) {
  return (
    <div className="job">
      <button className="job-head" aria-expanded={open} onClick={onClick}>
        <span className="job-type">{job.type}</span>
        <span className={`status ${job.status}`}>{STATUS_TEXT[job.status]}</span>
        <span className="bar" role="progressbar" aria-label="Progress" aria-valuenow={Math.round(job.progress)}>
          <i className={job.status} style={{ width: `${job.status === 'failed' ? 100 : job.progress}%` }} />
        </span>
        <span className="muted job-step">
          {job.status === 'failed' ? `${job.error}. ${job.error === 'Not enough credits' ? 'Nothing was taken.' : 'Credits are back.'}`
            : job.status === 'completed' ? `by ${job.worker}` : job.step}
          {job.attempt > 1 && `, attempt ${job.attempt}`}
        </span>
      </button>
      {open && <JobDetails job={job} />}
    </div>
  );
}

function JobDetails({ job }: { job: LiveJob }) {
  const [spans, setSpans] = useState<Span[]>([]);
  useEffect(() => {
    // The last span (analytics) is written a moment after the job is finished.
    const load = () => call<{ spans: Span[] }>(`/api/jobs/${job.id}/trace`).then((trace) => setSpans(trace.spans), () => {});
    void load();
    const later = setTimeout(load, 1500);
    return () => clearTimeout(later);
  }, [job.id, job.status]);

  const start = Math.min(...spans.map((span) => span.start));
  const total = Math.max(1, ...spans.map((span) => span.end - start));
  return (
    <div className="details">
      {job.result && <pre>{job.result}</pre>}
      <p className="muted">Correlation ID <code>{job.correlation_id}</code> (search it in the logs)</p>
      <table className="trace">
        <tbody>
          {spans.map((span, index) => (
            <tr key={index}>
              <td>{span.service}</td>
              <td>{span.name}</td>
              <td className="trace-lane">
                <i title={`${span.name}: ${span.end - span.start} ms`}
                  style={{ left: `${((span.start - start) / total) * 100}%`, width: `${((span.end - span.start) / total) * 100}%` }} />
              </td>
              <td className="number">{span.end - span.start} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
