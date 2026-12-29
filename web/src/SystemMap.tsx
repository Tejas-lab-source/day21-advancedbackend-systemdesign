import type { SystemState } from './types.ts';

const WIDTH = 1240;
const HEIGHT = 560;
const BOX = { width: 184, height: 78 };

// Where each part is drawn (the middle of its box).
const PLACES: Record<string, { x: number; y: number; label: string }> = {
  user: { x: 104, y: 210, label: 'Users' },
  gateway: { x: 370, y: 210, label: 'Gateway' },
  'api-1': { x: 636, y: 90, label: 'API 1' },
  'api-2': { x: 636, y: 330, label: 'API 2' },
  postgres: { x: 370, y: 480, label: 'PostgreSQL' },
  rabbitmq: { x: 890, y: 90, label: 'RabbitMQ' },
  redis: { x: 890, y: 330, label: 'Redis Stream' },
  'worker-1': { x: 1136, y: 50, label: 'Worker 1' },
  'worker-2': { x: 1136, y: 160, label: 'Worker 2' },
  'worker-3': { x: 1136, y: 270, label: 'Worker 3' },
  projector: { x: 1136, y: 480, label: 'Projector' },
};

const LINES: [from: string, to: string][] = [
  ['user', 'gateway'], ['gateway', 'api-1'], ['gateway', 'api-2'],
  ['api-1', 'postgres'], ['api-2', 'postgres'],
  ['api-1', 'rabbitmq'], ['api-2', 'rabbitmq'], ['api-1', 'redis'], ['api-2', 'redis'],
  ['rabbitmq', 'worker-1'], ['rabbitmq', 'worker-2'], ['rabbitmq', 'worker-3'],
  ['worker-1', 'redis'], ['worker-2', 'redis'], ['worker-3', 'redis'],
  ['redis', 'projector'],
];

export function SystemMap({ system }: { system: SystemState }) {
  const isShown = (name: string) => name === 'user' || name in system.parts;
  const isUp = (name: string) => name === 'user' || system.parts[name]?.up === true;
  const speed = (from: string, to: string) =>
    system.traffic.find((one) => one.from === from && one.to === to)?.perSecond ?? 0;

  function detail(name: string): string {
    if (name === 'user') return `${sum(system, 'user').toFixed(1)} live events/s`;
    if (!isUp(name)) return '✕ DOWN';
    if (name === 'rabbitmq') return `${system.queueDepth} waiting`;
    if (name === 'postgres') return `${system.outboxWaiting} in outbox`;
    if (name === 'redis') return `${system.projectorLag} not counted yet`;
    if (name.startsWith('worker')) return `✓ ${system.parts[name].inFlight ?? 0} running`;
    return '✓ up';
  }

  return (
    <svg className="map" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Live system map">
      {LINES.filter(([from, to]) => isShown(from) && isShown(to)).map(([from, to]) => {
        const [a, b] = [PLACES[from], PLACES[to]];
        const perSecond = isUp(from) ? speed(from, to) : 0;
        const path = `M${a.x},${a.y} L${b.x},${b.y}`;
        const dots = Math.min(4, Math.ceil(perSecond / 2));
        return (
          <g key={`${from}-${to}`} className={perSecond > 0 ? 'line active' : 'line'}>
            <path d={path} />
            {Array.from({ length: dots }, (_, index) => (
              <circle key={index} r="6">
                <animateMotion dur="1.6s" begin={`${(-1.6 * index) / dots}s`} repeatCount="indefinite" path={path} />
              </circle>
            ))}
          </g>
        );
      })}
      {Object.entries(PLACES).filter(([name]) => isShown(name)).map(([name, { x, y, label }]) => (
        <g key={name} className={isUp(name) ? 'part' : 'part down'}
          transform={`translate(${x - BOX.width / 2}, ${y - BOX.height / 2})`}>
          <rect width={BOX.width} height={BOX.height} rx="12" />
          <text className="part-name" x={BOX.width / 2} y="33">{label}</text>
          <text className="part-detail" x={BOX.width / 2} y="61">{detail(name)}</text>
        </g>
      ))}
    </svg>
  );
}

const sum = (system: SystemState, to: string) =>
  system.traffic.filter((one) => one.to === to).reduce((total, one) => total + one.perSecond, 0);
