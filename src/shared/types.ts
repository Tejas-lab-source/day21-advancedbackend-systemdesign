export const JOB_TYPES = ['summarise', 'classify', 'report'] as const;
export type JobType = (typeof JOB_TYPES)[number];

/** Price of each job, in credits. */
export const JOB_COST: Record<JobType, number> = { classify: 1, summarise: 2, report: 5 };

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export type Job = {
  id: string;
  user_id: string;
  type: JobType;
  input: string;
  status: JobStatus;
  cost: number;
  attempt: number;
  worker: string | null;
  correlation_id: string;
  idempotency_key: string;
  result: string | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
};

/** What travels through RabbitMQ. Only IDs: the worker reads the job itself from PostgreSQL. */
export type JobMessage = { jobId: string; correlationId: string };

export type JobEventKind =
  | 'job.accepted' | 'credits.reserved' | 'job.progress' | 'job.completed' | 'job.failed';

/** What travels through the Redis Stream. */
export type JobEvent = {
  eventId: string; // readers use this to skip an event they have already seen
  kind: JobEventKind;
  jobId: string;
  userId: string;
  type: JobType;
  correlationId: string;
  attempt: number;
  at: string;
  worker?: string;
  progress?: number; // 0 to 100
  step?: string;
  credits?: number; // reserved, spent or refunded, depending on the kind
  durationMs?: number;
  result?: string;
  error?: string;
};
