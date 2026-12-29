# Architecture

One platform that runs AI jobs. It joins the ideas from the series: gateway, queue, events, live updates and recovery.

## The promise

> If the platform answers **202 Accepted**, the job will finish **exactly once from the user's view**, or it will fail and the credits come back.

Every design choice below protects this one sentence.

## The parts

```mermaid
flowchart LR
  user([Browser]) -->|HTTP + SSE| gw[Gateway<br/>auth, rate limit,<br/>correlation ID]
  gw --> api1[api-1]
  gw --> api2[api-2]
  api1 & api2 -->|job + outbox<br/>in one transaction| pg[(PostgreSQL<br/>source of truth)]
  api1 & api2 -->|outbox relay| mq{{RabbitMQ<br/>jobs queue}}
  mq --> w1[worker-1] & w2[worker-2] & w3[worker-3]
  w1 & w2 & w3 -->|saga steps| pg
  w1 & w2 & w3 -->|progress| rs[[Redis Stream<br/>job events]]
  api1 & api2 -->|outbox relay| rs
  rs -->|live feed| api1 & api2
  rs --> proj[Projector]
  proj -->|analytics tables| pg
  ops[Ops service<br/>system map, chaos, check] -.->|reads /metrics,<br/>controls containers| gw
```

| Part | Copies | Job | Keeps state? |
|---|---|---|---|
| Gateway | 1 | Checks the API key, limits request rate, creates the correlation ID, picks a healthy API instance, serves the UI | No (rate-limit counters are in Redis) |
| API | 2 | Accepts jobs, answers reads, streams live progress. Also runs the **outbox relay** | No |
| Worker | 3 | Takes jobs from RabbitMQ and runs the saga | No |
| Projector | 1 | Reads job events and fills the analytics tables | No (its position is in Redis) |
| Ops | 1 | System map, chaos buttons, load, final check. A demo tool, not part of the product | Only the demo report |
| PostgreSQL | 1 | Source of truth: jobs, credits, outbox, analytics | Yes |
| RabbitMQ | 1 | Holds jobs until a worker confirms them | Yes, on disk |
| Redis | 1 | Job event stream, rate-limit counters, trace spans | Yes, saved to disk every second |

## Life of one job

1. The browser sends `POST /api/jobs` with an `Idempotency-Key`.
2. The gateway checks the key and the rate limit, adds `x-correlation-id`, and forwards to a healthy API.
3. The API writes the **job** and two **outbox rows** in one transaction. Then it answers 202.
4. The relay (inside every API instance) sends the outbox rows: the job to RabbitMQ, the event to the Redis Stream. A row is marked as sent only after the broker confirms.
5. A worker takes the message, claims the job, and runs the saga.
6. Each step writes its event in the same transaction as its data. The relay sends it.
7. Every API instance reads the stream and pushes events to its connected browsers with SSE.
8. The projector reads the same stream and updates the analytics tables.

## The saga

| Step | What it does | Undo |
|---|---|---|
| 1. Reserve | Take credits from the user, write a `reserve` line in the ledger | Refund |
| 2. Model | Run the model (seconds, outside any transaction) | Nothing to undo |
| 3. Save | Save the result and mark the job completed | Not needed, it is the last step |

If step 2 fails for good, one transaction gives the credits back, writes a `refund` line, and marks the job failed.

The worker is the **orchestrator**: one place that knows the order of the steps.

## How each failure is handled

| Failure | What protects us |
|---|---|
| Same request sent twice | Unique `(user_id, idempotency_key)`. The second call returns the first job |
| API dies after saving, before sending | The outbox row is in PostgreSQL. The other API's relay sends it |
| Relay sends twice | Consumers are safe to repeat |
| Worker dies in the middle | The message was not confirmed, so RabbitMQ gives it to another worker |
| Old worker is slow, not dead, and a new worker has the same job | **Fencing**: each claim raises `attempt`. A write with an old attempt number changes nothing |
| Credits reserved, then the worker dies | The ledger allows one `reserve` per job, so the next worker does not charge again |
| Broker restarts | Jobs are on disk in a durable queue. New jobs wait in the outbox. Clients reconnect alone |
| API instance stops | The gateway moves to the other one. The browser reconnects and continues from its last event ID |
| Job crashes every worker | After 5 attempts the job fails and is refunded |

## Delivery guarantees

| Path | Guarantee | Made safe by |
|---|---|---|
| Browser → API | At least once (retries) | Idempotency key |
| API → RabbitMQ | At least once | Outbox + publisher confirms |
| RabbitMQ → worker | At least once | Manual ack + claim + fencing |
| Worker → model | At least once: **the model can run twice** | Only one result is saved |
| State change → Redis Stream | At least once | Outbox. Readers skip event IDs they have seen |
| Progress ticks → Redis Stream | At most once | Nothing. Losing "40%" does not matter |
| Stream → analytics | At least once | `processed_events` in the same transaction |
| Stream → browser | At least once | SSE `Last-Event-ID` + event IDs |

At-least-once delivery + safe repeats = exactly once **from the user's view**.

## Main decisions

- **Relay inside the API, not a separate service.** `FOR UPDATE SKIP LOCKED` lets both copies share the work. One less thing to run, and no single relay that can die.
- **Two relay loops.** One for RabbitMQ and one for Redis. If RabbitMQ is down, live events still flow.
- **Redis Streams, not Kafka.** We need a log that several readers can follow and replay. We already need Redis for rate limits. One small server does both.
- **Credits are reserved by the worker, not by the API.** It keeps the API fast, and it makes the whole saga live in one file.
- **Fencing, not locks.** A lock needs a timeout, and a slow worker can pass it. A number that only goes up is simple and always correct.
- **PostgreSQL is the only source of truth.** Redis can lose its last second. Then the UI and analytics may miss an event, but no job and no credit is lost.

## Not used, and why

| Technology | Why it is left out |
|---|---|
| Kafka | Good for huge volume and long history. Here Redis Streams gives the same log idea with far less memory |
| WebSocket | Progress goes one way, server to browser. SSE is enough, reconnects by itself, and is plain HTTP |
| WebRTC, WebTransport | For peer-to-peer media and fast game data. Nothing here needs them |
| GraphQL | The UI needs a few fixed shapes. REST is simpler |
| gRPC | Useful between many internal services. Our services talk through the queue and the stream |
| Webhooks | Good for telling other companies' servers. Here the user is a browser |
| Redis Pub/Sub | It forgets messages. We need replay after a reconnect |
| Prometheus + Grafana | Every service has `/metrics` in Prometheus format, so they can be added. The system map already shows the numbers we need |
| OpenTelemetry + Jaeger | The right choice in production. Here a short span list per correlation ID in Redis shows the same idea |
| Kubernetes | Docker Compose is enough for one laptop |
| Temporal (workflow engine) | It would hide the saga. The goal here is to show how it works |
