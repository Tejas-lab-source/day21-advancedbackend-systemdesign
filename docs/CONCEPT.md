# The concept: one platform that survives failures

Read this from top to bottom. Every technical word is explained when it first appears.

## 1. The problem

You ask an AI app for a report. It costs 5 credits, and it takes some time. In the middle, a server crashes.

Now think about what can go wrong:

- The report is lost, but you paid.
- You click again, and you pay twice.
- The page waits forever, and nobody tells you anything.

**An everyday example: a restaurant.** The waiter writes your order on paper and hangs it in the kitchen. If one cook goes home, another cook takes the paper. The order is not in somebody's head, so it is not lost. And you get one bill.

On one computer, a program works or it does not. With many computers, *one part* can fail while the others continue. This is called a **partial failure**, and it is the main problem of a **distributed system** (many computers that work together as one).

## 2. The simple idea

1. Write the job down before you say "yes".
2. Give the work to somebody else through a queue.
3. If you are not sure it was done, do it again.
4. Make sure that doing it again changes nothing.

## 3. How it works, step by step

Words you need first:

- **Gateway**: the front door. All requests enter here.
- **API**: the program that answers requests from the browser.
- **Message broker**: a program that keeps messages for others. Ours is **RabbitMQ**.
- **Queue**: a waiting line inside the broker. Each message goes to one worker.
- **Worker**: a program that takes a message and does the slow work.
- **Transaction**: several database changes that are saved all together, or not at all.
- **Event**: a short note about something that has happened, like "job completed".
- **Stream**: a list of events that stays. Many readers can read it, each at its own place. Ours is a **Redis Stream**.
- **SSE** (Server-Sent Events): one long HTTP answer. The server keeps sending news to the browser.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant G as Gateway
  participant A as API
  participant P as PostgreSQL
  participant R as RabbitMQ
  participant W as Worker
  participant S as Redis Stream
  B->>G: POST /api/jobs + Idempotency-Key
  G->>A: + user + correlation ID
  A->>P: one transaction: job + outbox
  A-->>B: 202 Accepted
  A->>R: outbox relay sends the job
  R->>W: job
  W->>P: claim the job (attempt 1)
  W->>P: saga step 1: reserve credits
  W->>S: progress 20%, 40% ...
  S-->>B: live progress (API, SSE)
  W->>P: saga step 3: result + event in the outbox
  W->>R: ack (delete the message)
  A->>S: outbox relay sends "completed"
  S-->>B: completed (API, SSE)
  S->>P: projector updates analytics
```

### End-to-end: the flow of one job

1. **The gateway** checks the API key and the **rate limit** (how many requests one user may send per second). It creates a **correlation ID**: one ID that stays on the job everywhere, so we can follow it.
2. **The API** saves the job and answers `202 Accepted`. It means: "I have it, I will do it later."
3. **The outbox relay** sends the job to RabbitMQ. The **outbox** is a table with messages that wait to be sent.
4. **A worker** takes the job and runs a **saga**. A saga is a list of steps, and each step has an undo step. Here: reserve credits, run the model, save the result. The undo is the refund.
5. **Progress** goes to the stream, then to the browser.
6. **The worker confirms** the message (**ack**). Only then does RabbitMQ delete it.
7. **The projector** reads the events and updates the analytics tables. Tables that are prepared only for reading are called a **read model**.

## 4. How our code does it

### The gateway tries the next API: `src/gateway/proxy.ts`

```ts
for (const url of pool.candidates()) {
  try {
    const answer = await send(url, request, reply, headers);
    ...
    return;
  } catch (error) {
    pool.mark(url, false); // this one is down, try the next one
  }
}
```

It is safe to send a `POST` again only because every job request has an **idempotency key**. **Idempotent** means: doing it twice has the same effect as doing it once.

### Same request, same job: `src/api/jobs.ts`

```ts
insert into jobs (...) values (...)
on conflict (user_id, idempotency_key) do nothing
```

PostgreSQL itself refuses the second job. So it also works when both requests arrive at the same moment, on two different API instances.

### Save first, send later: `src/api/jobs.ts` and `src/shared/outbox.ts`

```ts
await queueJobMessage(tx, { jobId: job.id, correlationId: job.correlation_id });
await queueJobEvent(tx, jobEvent(job, { kind: 'job.accepted' }));
```

`tx` is the same transaction that saved the job. Without it, we could crash between "save" and "send". Then the job would be in the database, but no worker would ever hear about it. This is called the **dual write problem**.

### Two relays share the work: `src/api/outboxRelay.ts`

```sql
select ... from outbox where destination = $1 and sent_at is null
order by id limit 100 for update skip locked
```

`skip locked` means: skip the rows that somebody else is working on now. So both API instances can send at the same time.

### An old worker cannot write: `src/worker/saga.ts`

Each time a worker claims a job, the number `attempt` goes up. Every write checks this number:

```sql
update jobs set status = 'completed', result = $3, finished_at = now()
where id = $1 and attempt = $2 and status = 'running'
```

If another worker has claimed the job, the number is different. Then the update changes nothing. This is called **fencing**.

### Credits move once: `src/shared/schema.sql`

```sql
primary key (job_id, kind)   -- kind is 'reserve' or 'refund'
```

One job can have one reserve line and one refund line. Never two. The refund copies the reserve line, so it always gives back the correct amount.

### Continue after a lost connection: `src/api/liveFeed.ts`

Each live event carries its ID from the stream. When the browser reconnects, it sends the last ID it saw (`Last-Event-ID`). The API, maybe a *different* one, reads the missed events from the stream.

### Metrics and tracing: `src/shared/metrics.ts`, `src/shared/trace.ts`

- **Metrics** are numbers over time, like "messages per second". Every service shows them on `/metrics`. The system map is drawn from them.
- **Tracing** shows the steps of one job, and how long each took. Open a job on the Jobs page to see it.

## 5. What happens when things fail

| What fails | What happens | What the user sees |
|---|---|---|
| A worker dies | The connection closes. RabbitMQ gives its unconfirmed jobs to other workers. They start again as attempt 2 | The job takes longer |
| RabbitMQ restarts | Jobs in the queue are on disk. New jobs wait in the outbox. Everybody reconnects | New jobs start later |
| A worker finished, but could not confirm | RabbitMQ sends the job again. The worker sees "already finished" and skips it | Nothing |
| One API stops | The gateway uses the other one. The browser reconnects by itself | A short pause |
| Both APIs stop | The gateway answers 503. Nothing is accepted, so nothing is promised | An error, try again |
| The model fails | 3 tries, then the refund | "Failed", and the credits are back |
| Redis restarts | Live updates pause. Jobs continue. Then the outbox sends the events | Progress stops for a moment |
| PostgreSQL restarts | Nothing new is accepted. Workers give jobs back to the queue and try again | An error, then normal |
| The job kills every worker | After 5 attempts we stop and refund | "Failed", and the credits are back |

I tested the Redis and PostgreSQL rows by hand too: I restarted PostgreSQL and Redis and killed an API together, under load. All accepted jobs finished, and every balance was correct.

### Delivery guarantees across the whole path

- **At most once**: send it, and hope. It can be lost.
- **At least once**: send it again until it is confirmed. It can arrive twice.
- **Exactly once delivery** over a network is not possible in general. If the answer is lost, the sender cannot know if the message arrived.

So we use *at least once*, and we make repeats harmless:

| Part of the path | Guarantee | Why a repeat is harmless |
|---|---|---|
| Browser → API | At least once, if the client tries again | Unique idempotency key |
| Outbox → RabbitMQ | At least once | The worker checks the job status |
| RabbitMQ → worker | At least once | Claim + fencing |
| Worker → model | At least once | Only one result is saved |
| Credits | **Exactly once effect** | Ledger key + transaction |
| Outbox → stream | At least once | Every event has an ID |
| Progress ticks | At most once | The next tick repairs it |
| Stream → analytics | At least once | Event ID saved with the totals |
| Stream → browser | At least once | Old events are ignored |

The result: **exactly once from the user's view**. It is not magic. It is "at least once" plus "safe to repeat".

## 6. How each earlier day fits here

Days 1 to 13 follow the repositories of the series. Day 18 (Saga) is named in the Day 13 project.

| Day | Concept | Where it is used here | What would break without it |
|---|---|---|---|
| 1 | WebSocket and polling | Not used. The system map uses simple polling, once per second | Without polling, the map needs one more live channel |
| 2 | Server-Sent Events | Live progress: `src/api/liveFeed.ts` | The user must reload the page to see progress |
| 3 | Long polling | The idea lives in the blocking read of the stream: wait until there is news | We would ask Redis many times per second |
| 4 | WebRTC | Not used. No video or browser-to-browser data | Nothing |
| 5 | WebTransport | The idea only: a lost progress tick does not matter, a lost result does | We would treat both the same, and work too much |
| 6 | REST API, idempotency | Job API: `src/api/main.ts`, `src/api/jobs.ts` | A double click creates and charges two jobs |
| 7 | GraphQL | Not used. The page needs a few fixed shapes | Nothing |
| 8 | gRPC | Not used. Our services talk through the queue and the stream | Nothing |
| 9 | Webhooks: retry + ignore copies | The same rule everywhere: try again, and make copies harmless | Lost jobs, or double effects |
| 10 | RabbitMQ | The jobs queue: `src/shared/rabbit.ts` | A dead worker takes its jobs with it |
| 11 | Kafka: a log with many readers | The same idea, with a smaller tool (Redis Streams) | Live page and analytics could not read the same events |
| 12 | Redis Streams | Job events: `src/shared/redis.ts` | No replay after a lost connection |
| 13 | Events, outbox, correlation ID | `src/shared/outbox.ts`, `src/api/outboxRelay.ts` | A crash between "save" and "send" loses a job |
| 14–17 | <!-- TODO (Tejas): these repos were empty when this was written, so no topic was guessed. Fill in yours. --> *To be filled in* | See the list below | |
| 18 | Saga | `src/worker/saga.ts` | A failed job keeps the credits |
| 19–20 | <!-- TODO (Tejas): fill in your topics --> *To be filled in* | See the list below | |

Other ideas in this project. Use them to fill the open rows:

| Concept | Where it is used here | What would break without it |
|---|---|---|
| API gateway | `src/gateway/main.ts` | Every service must check users by itself |
| Rate limiting (token bucket) | `src/gateway/rateLimit.ts` | One user can fill the queue for everybody |
| Load balancing and health checks | `src/gateway/proxy.ts` | A dead API still gets half of the requests |
| Read model (CQRS) | `src/projector/project.ts` | The analytics page scans the whole jobs table |
| Fencing | `src/worker/saga.ts` | A slow old worker overwrites a new result |
| Metrics and tracing | `src/shared/metrics.ts`, `src/shared/trace.ts` | You know that it is slow, but not where |
| Chaos testing | `src/ops/failureDemo.ts` | You only hope that recovery works |

## 7. Many servers and many users

### Bottlenecks

A **bottleneck** is the slowest part. It decides the speed of everything.

Here it is **the model**. One worker runs 4 jobs at the same time, and one simulated job takes about 2.5 seconds. So by calculation (not a benchmark), one worker finishes about 4 / 2.5 = 1.6 jobs per second, and three workers about 4.8.

After the model, the next ones are:

1. **PostgreSQL.** Every step of every job writes there.
2. **One busy user.** All credit changes of one user change the same row, so they wait for each other.
3. **The live feed.** Every API instance reads every event, also events for users that are connected to another instance.

### What to scale first

1. **Workers.** Copy a worker service in `docker-compose.yml`. No code changes. RabbitMQ shares the work.
2. **API instances.** They keep nothing in memory that matters. Add the new URL to `API_URLS`.
3. **PostgreSQL.** First a bigger machine and a connection pooler, then read replicas for the lists and analytics.

Watch the **queue depth** (waiting jobs). If it goes up all the time, you need more workers. If it stays near zero, more workers do not help.

### Single points of failure that still remain

A **single point of failure** is a part with no second copy.

| Part | If it dies | What a real system does |
|---|---|---|
| Gateway | Nobody can enter | Two gateways behind a cloud load balancer |
| PostgreSQL | Nothing is accepted or finished | A standby copy with automatic failover |
| RabbitMQ (one node) | Jobs wait in the outbox. If the disk is lost, sent jobs are lost too | A cluster of 3 nodes. Our queue type (quorum) is ready for it |
| Redis | No live updates, no rate limit | A replica with automatic failover |
| Projector | Analytics are late, then it catches up | A second reader in the same group |
| The laptop | Everything | Several machines in different zones |

### 10x users

- More workers and API instances, started automatically when the queue grows (**autoscaling**).
- Two gateways, a RabbitMQ cluster, and a PostgreSQL standby.
- Limits per user in the queue, so one big customer cannot block the others.
- Clean the outbox table. Move old jobs to cheaper storage.

### 100x users

- Split the data: many PostgreSQL databases, each with a part of the users (**sharding** by user ID).
- Kafka in place of Redis Streams, because one Redis stream lives on one machine.
- Separate queues for each job type, and for paid and free users.
- A real model platform with GPUs, and batches (many texts in one model call).
- Several regions, so users are near a server.

## 8. When to use it, and when not

**Use this design when** the work is slow, losing it is expensive, money moves, and traffic comes in waves.

**Do not use it when** the work takes 50 ms, or you have few users and one server. A single program with one database is easier to build, test and repair. Start there.

| Design | Good | Bad | Choose it when |
|---|---|---|---|
| Direct call: the API runs the model | Very simple | A crash loses the job. The user waits. No protection in a rush | Fast work, small app |
| Jobs table in PostgreSQL, workers ask for jobs | One system less. Very safe | More load on the database at high volume | Small and medium systems. Often the best start |
| **Queue + outbox + saga (this project)** | Safe, workers scale alone, waves are no problem | More parts to run and understand | Slow, expensive work with many workers |
| Workflow engine (Temporal, AWS Step Functions) | Retries and state are done for you | A new big system to learn and run | Long flows with many steps |
| Serverless functions + cloud queue | No servers to manage | Time limits, cost at high volume, bound to one provider | Traffic that is often zero |

## 9. Common mistakes and wrong beliefs

- **"RabbitMQ gives exactly once."** No. It gives at least once, if you use acks. Your code must handle copies.
- **"I save the job, then I send the message. That is enough."** A crash in between loses the message. Use an outbox.
- **Ack at the start of the work.** Then a crash loses the job. Ack at the end.
- **"A saga is a rollback."** A rollback removes changes as if they never happened. A saga does a new step that repairs, and others may see the time in between.
- **"A lock is enough to stop two workers."** Locks end after a time. A slow worker may wake up later and still write. Fencing stops that.
- **"Microservices make it fast."** They add network calls. They help you scale and fail in parts.
- **"It recovers."** Not if you never tested it. The first version of this project crashed when PostgreSQL restarted. Later, on GitHub's machines, asking for the address of the stopped `api-1` took many seconds, and that also blocked the healthy `api-2`. Tests found both problems, not the design.

## 10. Interview questions

**1. How do you make sure an accepted job is never lost?**
The job and its outbox message are saved in one transaction before we answer 202. A relay sends the message until RabbitMQ confirms it. The worker acks only after the result is saved.

**2. What happens if a worker dies in the middle?**
It did not ack, so RabbitMQ gives the job to another worker. That worker raises the attempt number and starts again. Credits are not reserved again, because the ledger allows one reserve per job.

**3. Can two workers run the same job at the same time?**
Yes, for example after a lost connection. Both may run the model, but only the newest attempt can save. The old one changes zero rows.

**4. Do you have exactly-once delivery?**
No. I have at-least-once delivery and idempotent processing. Together the user sees each effect once.

**5. Why both RabbitMQ and Redis Streams?**
A job must go to one worker and then disappear. That is a queue. An event must go to many readers, and be readable again. That is a log.

**6. Why not one database transaction for the whole job?**
The model takes seconds. A transaction that is open for so long holds locks and a connection. Many of them would block the database. So we use short transactions and an undo step.

**7. What do you scale first?**
Workers, because the model is the slow part. I look at the queue depth. If it grows, I add workers. The database is next.

**8. What is the weakest point of your design?**
PostgreSQL. It is one node, and everything depends on it. The first thing I would add is a standby with automatic failover.

## 11. Ten lines to read before recording

1. The promise: if we say "accepted", the job finishes once, or the credits come back.
2. The gateway checks the user, the speed, and which API is alive.
3. The API saves the job and its message together. That is the outbox.
4. RabbitMQ holds each job until a worker confirms it.
5. The saga: reserve credits, run the model, save the result. If it fails: refund.
6. The attempt number stops an old worker from writing. That is fencing.
7. Events go to a Redis Stream. The live page and the analytics read the same stream.
8. Every part delivers at least once, and every part can handle a copy.
9. The model is the slow part, so I scale workers first.
10. PostgreSQL, RabbitMQ, Redis and the gateway still have only one copy.
