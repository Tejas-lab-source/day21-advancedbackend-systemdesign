import { useState } from 'react';
import { pressOps } from './api.ts';
import { useSystem } from './hooks.ts';
import { SystemMap } from './SystemMap.tsx';
import type { DemoState, SystemState } from './types.ts';

export function SystemPage() {
  const state = useSystem();
  const [message, setMessage] = useState('');
  if (!state) return <p className="muted">Loading the system map…</p>;
  const { system, demo } = state;

  const press = (path: string) => () =>
    pressOps(path).then(() => setMessage(''), (error: Error) => setMessage(error.message));

  return (
    <div className="system-page">
      <section className="card">
        <Numbers system={system} />
        <SystemMap system={system} />
        <Chaos system={system} busy={demo.running} press={press} />
        <p className="muted" role="status">{message || 'Moving dots are real messages per second. The buttons stop real containers. Workers also save to PostgreSQL (line not drawn).'}</p>
      </section>
      <FailureDemo demo={demo} start={press('demo')} />
    </div>
  );
}

function Numbers({ system }: { system: SystemState }) {
  const running = Object.values(system.parts).reduce((sum, part) => sum + (part.inFlight ?? 0), 0);
  const workers = Object.entries(system.parts).filter(([name]) => name.startsWith('worker'));
  const perSecond = system.traffic.filter((one) => one.to === 'gateway').reduce((sum, one) => sum + one.perSecond, 0);
  return (
    <div className="tiles">
      <div className="tile"><span>Requests per second</span><strong>{perSecond.toFixed(1)}</strong></div>
      <div className="tile"><span>Waiting in RabbitMQ</span><strong>{system.queueDepth ?? '?'}</strong></div>
      <div className="tile"><span>Waiting in outbox</span><strong>{system.outboxWaiting ?? '?'}</strong></div>
      <div className="tile"><span>Jobs running</span><strong>{running}</strong></div>
      <div className="tile"><span>Workers up</span><strong>{workers.filter(([, part]) => part.up).length} of {workers.length}</strong></div>
    </div>
  );
}

type ChaosProps = { system: SystemState; busy: boolean; press: (path: string) => () => void };

function Chaos({ system, busy, press }: ChaosProps) {
  const button = (part: string, label: string, action: string) => part in system.parts && (
    <button key={action} className="danger" disabled={busy || !system.parts[part].up} onClick={press(`chaos/${action}`)}>{label}</button>
  );
  return (
    <div className="buttons">
      <button disabled={busy} onClick={press('load')}>Send 30 jobs</button>
      {['worker-1', 'worker-2', 'worker-3'].map((name) => button(name, `Kill ${name}`, `kill-${name}`))}
      {button('rabbitmq', 'Restart RabbitMQ', 'restart-rabbitmq')}
      {button('api-1', 'Stop api-1', 'stop-api-1')}
      {button('api-2', 'Stop api-2', 'stop-api-2')}
      <button disabled={busy} onClick={press('chaos/heal')}>Start everything</button>
    </div>
  );
}

const ICONS = { waiting: '○', running: '▶', done: '✓' };

function FailureDemo({ demo, start }: { demo: DemoState; start: () => void }) {
  const { report } = demo;
  return (
    <section className="card demo">
      <h2>Failure demo</h2>
      <button className="primary" disabled={demo.running} onClick={start}>
        {demo.running ? `Running… ${demo.seconds} s` : 'Run failure demo'}
      </button>

      <ol className="steps">
        {demo.steps.map((step) => (
          <li key={step.name} className={step.status}>
            <b>{ICONS[step.status]}</b>
            <span>{step.name}{step.detail && step.name !== 'Check every job' && <small>{step.detail}</small>}</span>
          </li>
        ))}
      </ol>

      <div className="finished">
        <span>Finished <strong>{demo.finished}</strong> of <strong>{demo.accepted}</strong> accepted jobs</span>
        <span className="bar"><i style={{ width: `${demo.accepted ? (demo.finished / demo.accepted) * 100 : 0}%` }} /></span>
      </div>

      {demo.error && <p className="verdict bad">✕ The demo stopped: {demo.error}</p>}
      {report && (
        <>
          <p className={`verdict ${report.passed ? 'good' : 'bad'}`}>{report.passed ? '✓ CHECK PASSED' : '✕ CHECK FAILED'}</p>
          <p className="sum">
            {report.facts.accepted} accepted = {report.facts.completed} completed + {report.facts.failed} failed and refunded
          </p>
          <ul className="checks">
            {report.lines.map((line) => (
              <li key={line.name}>
                <b className={line.passed ? 'good' : 'bad'}>{line.passed ? '✓' : '✕'}</b>
                <span>{line.name}<small>{line.detail}</small></span>
              </li>
            ))}
          </ul>
          {demo.notes.map((note) => <p key={note} className="muted">{note}</p>)}
        </>
      )}
    </section>
  );
}
