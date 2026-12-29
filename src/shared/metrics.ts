import { collectDefaultMetrics, Counter, Gauge, Histogram, register } from '@prometheus-io/client';

// Standard Prometheus format, on /metrics of every service.
collectDefaultMetrics();
export { register };

/** Every message or request between two parts. The system map draws its lines from this. */
export const traffic = new Counter({
  name: 'final_traffic_total',
  help: 'Messages and requests from one part to another',
  labelNames: ['from', 'to'],
});

export const jobsInFlight = new Gauge({
  name: 'final_jobs_in_flight',
  help: 'Jobs this worker is running now',
});

export const jobsHandled = new Counter({
  name: 'final_jobs_handled_total',
  help: 'Messages a worker has finished with, by outcome',
  labelNames: ['outcome'],
});

export const modelSeconds = new Histogram({
  name: 'final_model_seconds',
  help: 'How long the model took',
  buckets: [0.5, 1, 2, 3, 5, 10, 30, 60],
});
