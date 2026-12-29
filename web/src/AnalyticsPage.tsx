import { useEffect, useState } from 'react';
import { call } from './api.ts';

type Analytics = {
  byType: {
    type: string; completed: number; failed: number;
    credits_spent: number; credits_refunded: number; average_ms: number | null;
  }[];
  byMinute: { minute: string; completed: number; failed: number }[];
};

export function AnalyticsPage() {
  const [data, setData] = useState<Analytics | null>(null);
  useEffect(() => {
    const load = () => call<Analytics>('/api/analytics').then(setData, () => {});
    void load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, []);
  if (!data) return <p className="muted">Loading…</p>;

  const total = (field: 'completed' | 'failed' | 'credits_spent' | 'credits_refunded') =>
    data.byType.reduce((sum, row) => sum + row[field], 0);

  return (
    <div className="analytics-page">
      <div className="tiles">
        <div className="tile card"><span>Jobs completed</span><strong>{total('completed')}</strong></div>
        <div className="tile card"><span>Jobs failed</span><strong>{total('failed')}</strong></div>
        <div className="tile card"><span>Credits spent</span><strong>{total('credits_spent')}</strong></div>
        <div className="tile card"><span>Credits refunded</span><strong>{total('credits_refunded')}</strong></div>
      </div>
      <section className="card">
        <h2>Finished jobs per minute, last 30 minutes</h2>
        <MinuteChart rows={data.byMinute} />
      </section>
      <section className="card">
        <h2>By job type</h2>
        <table>
          <thead>
            <tr><th>Type</th><th>Completed</th><th>Failed</th><th>Credits spent</th><th>Credits refunded</th><th>Average time, accepted to completed</th></tr>
          </thead>
          <tbody>
            {data.byType.map((row) => (
              <tr key={row.type}>
                <td>{row.type}</td>
                <td className="number">{row.completed}</td>
                <td className="number">{row.failed}</td>
                <td className="number">{row.credits_spent}</td>
                <td className="number">{row.credits_refunded}</td>
                <td className="number">{row.average_ms === null ? '–' : `${(row.average_ms / 1000).toFixed(1)} s`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">These totals are a read model: a separate process fills them from the event stream.</p>
      </section>
    </div>
  );
}

/** One column per minute. Empty minutes stay empty, so the time axis is honest. */
function MinuteChart({ rows }: { rows: Analytics['byMinute'] }) {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const minutes = Array.from({ length: 30 }, (_, index) => {
    const time = now - (29 - index) * 60_000;
    const row = rows.find((one) => new Date(one.minute).getTime() === time);
    return { time, completed: row?.completed ?? 0, failed: row?.failed ?? 0 };
  });
  const highest = Math.max(1, ...minutes.map((one) => one.completed + one.failed));
  const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <p className="legend"><i className="completed" /> Completed <i className="failed" /> Failed</p>
      <div className="columns">
        {minutes.map((one) => {
          const count = one.completed + one.failed;
          return (
            <div key={one.time} className="column" tabIndex={0} aria-label={`${clock(one.time)}: ${one.completed} completed, ${one.failed} failed`}>
              <span className="tooltip">{clock(one.time)}<br />{one.completed} completed<br />{one.failed} failed</span>
              {count > 0 && <b>{count}</b>}
              {one.failed > 0 && <i className="failed" style={{ height: `${(one.failed / highest) * 75}%` }} />}
              {one.completed > 0 && <i className="completed" style={{ height: `${(one.completed / highest) * 75}%` }} />}
            </div>
          );
        })}
      </div>
      <div className="axis"><span>{clock(minutes[0].time)}</span><span>{clock(minutes[15].time)}</span><span>{clock(minutes[29].time)}</span></div>
    </>
  );
}
