-- Safe to run many times: every service runs it at start.

create table if not exists users (
  id text primary key,
  credits int not null check (credits >= 0),
  starting_credits int not null
);

create table if not exists jobs (
  id uuid primary key,
  user_id text not null references users(id),
  type text not null,
  input text not null,
  status text not null default 'queued',
  cost int not null,
  attempt int not null default 0,          -- goes up each time a worker claims the job (the "fencing" number)
  worker text,
  correlation_id uuid not null,
  idempotency_key text not null,
  result text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (user_id, idempotency_key)        -- the same request sent twice can never create two jobs
);
create index if not exists jobs_newest on jobs (user_id, created_at desc);

-- One line per credit movement. The primary key means: one reserve and one refund per job, never more.
create table if not exists credit_ledger (
  job_id uuid not null references jobs(id),
  kind text not null check (kind in ('reserve', 'refund')),
  user_id text not null references users(id),
  amount int not null,
  created_at timestamptz not null default now(),
  primary key (job_id, kind)
);

-- Messages waiting to be sent. Written in the same transaction as the data they talk about.
create table if not exists outbox (
  id bigserial primary key,
  destination text not null check (destination in ('rabbitmq', 'redis')),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists outbox_waiting on outbox (destination, id) where sent_at is null;

-- The read model for the analytics page. Only the projector writes here.
create table if not exists processed_events (
  event_id uuid primary key
);
create table if not exists analytics_by_type (
  type text primary key,
  completed int not null default 0,
  failed int not null default 0,
  credits_spent int not null default 0,
  credits_refunded int not null default 0,
  total_duration_ms bigint not null default 0
);
create table if not exists analytics_by_minute (
  minute timestamptz primary key,
  completed int not null default 0,
  failed int not null default 0
);

-- Simulated users. "load-*" users belong to the load generator.
insert into users (id, credits, starting_credits) values
  ('alice', 100, 100), ('bob', 100, 100),
  ('load-1', 100000, 100000), ('load-2', 100000, 100000), ('load-3', 100000, 100000)
on conflict do nothing;
