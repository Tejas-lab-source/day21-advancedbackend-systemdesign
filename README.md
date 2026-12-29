# Distributed AI Platform

**Day 21 of 21 Days of Advanced Backend & System Design. Topic: Final Distributed System.**

One platform that joins the earlier ideas: gateway, queue, events, live updates and recovery.

You send AI jobs (summarise, classify, report) and watch them live. Then you press one button. It kills a worker, restarts the message broker and stops an API instance, all under load. At the end a check proves that every accepted job finished exactly once from the user's view, or failed and was refunded.

> **Real:** the services, the databases, RabbitMQ, the crashes, the recovery, the timings.
> **Simulated:** the users, the texts, the credits, and the AI model (simple text rules and a timer). You can switch to a real or local model.

## Screenshots and video

<!-- ===== TODO (Tejas): put your screenshots and video link here ===== -->

📷 *Screenshot 1: system map under load. To be added.*

📷 *Screenshot 2: CHECK PASSED after the failure demo. To be added.*

🎥 *Video link: to be added.*

<!-- ===== end of the marked place ===== -->

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|HTTP + SSE| gw[Gateway<br/>auth, rate limit, correlation ID]
  gw --> api1[api-1] & api2[api-2]
  api1 & api2 -->|job + outbox| pg[(PostgreSQL)]
  api1 & api2 -->|outbox relay| mq{{RabbitMQ}}
  mq --> w1[worker-1] & w2[worker-2] & w3[worker-3]
  w1 & w2 & w3 -->|saga steps| pg
  w1 & w2 & w3 -->|progress| rs[[Redis Stream]]
  api1 & api2 <-->|events out, live feed in| rs
  rs --> proj[Projector] -->|analytics tables| pg
```

The full design, and why each part exists: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Learn the concept from zero: [docs/CONCEPT.md](docs/CONCEPT.md).

## Run it

You need only **Docker** with Compose v2.24 or newer (Docker Desktop on Windows and macOS, Docker Engine 25 or newer on Linux). The command is the same on Windows (PowerShell), macOS and Linux:

```bash
docker compose up --build -d --wait
```

Open **http://localhost:8021**. The first run downloads images, so it takes longer.

**Lite profile, for a laptop with 8 GB:** two workers and smaller memory limits.

```bash
docker compose -f docker-compose.yml -f docker-compose.lite.yml up --build -d --wait
```

- **Windows and macOS:** start Docker Desktop first. On Windows use Linux containers (the default, with WSL 2).
- **Linux:** your user must be allowed to use Docker. With rootless Docker the chaos buttons do not work, because `/var/run/docker.sock` is in another place.

Memory in my test runs (`docker stats`): about 690 MiB for all 11 containers at rest, and about 500 MiB for the lite profile in the middle of the failure demo. Docker Desktop itself needs more on top.

You do not need a `.env` file. To change a port or a speed, copy `.env.example` to `.env`.

### Other commands

With Node.js 24 or newer there are short commands. No `npm install` is needed for these:

| Command | What it does |
|---|---|
| `npm start` / `npm run start:lite` | Start everything |
| `npm run demo` | The failure demo in the terminal |
| `npm run logs` | Follow the story in the logs |
| `npm test` | All tests, with a real PostgreSQL, RabbitMQ and Redis in Docker |
| `npm run stop` | Stop everything, keep the data |
| `npm run reset` | Stop everything and **delete the data** |

The RabbitMQ page is at http://localhost:15672 (user `demo`, password `local-demo-only`).

## Try the failure demo

Open the **System map** and press **Run failure demo**. Or, from the terminal:

```bash
npm run demo
```

What happens, all for real:

1. 120 simulated jobs arrive, 5 per second. Some requests are sent twice, and some jobs are made to fail.
2. The busiest worker is killed with SIGKILL, in the middle of its jobs.
3. RabbitMQ is restarted. New jobs wait in the outbox.
4. `api-1` is stopped. The gateway uses `api-2`, and live connections move there.
5. When all jobs are finished, the check compares what clients were promised with the database, the credit ledger, the balances, the analytics, and what users saw live.
6. Everything that was stopped is started again.

Output of one of my runs (it took about 45 seconds):

```
  7 s  Send load: Jobs are arriving, workers are busy
 11 s  Kill a worker: worker-1 died with about 4 job(s) in its hands
 20 s  Restart RabbitMQ: The broker was away for 4.9 s. New jobs waited in the outbox
 23 s  Stop one API instance: The gateway sends everything to api-2
 42 s  Wait for all jobs: 132 requests sent, 0 tried again, 0 given up
 42 s  Check every job: Passed
       PASS  Every accepted job is finished (120 of 120)
       PASS  No request created two jobs (120 requests, 120 jobs)
       PASS  Completed jobs: one result, paid once (105 of 105)
       PASS  Failed jobs: credits refunded (15 of 15)
       PASS  Every user balance matches the ledger (all correct)
       PASS  Analytics counted every finished job once (120 counted, 120 finished)
       PASS  Users saw each job finish exactly once (120 of 120)
       4 job(s) were started more than once. The user still saw one result.
       Live connections were lost and opened again 2 time(s).
PASSED
```

You can also break things by hand with the red buttons, and press **Start everything** to repair.

## Follow one job

Every log line has the correlation ID. Copy the first 8 characters from the job details on the **Jobs** page, and search:

```bash
docker compose logs --no-log-prefix | grep corr=7b38ee4b
```

On Windows PowerShell, use `Select-String` in place of `grep`.

## Use a real or local model (optional)

The fake model is the default and needs no key. Any API with the OpenAI "chat completions" shape works. Example for [Ollama](https://ollama.com) on your laptop, in `.env`:

```
MODEL_PROVIDER=openai-compatible
MODEL_URL=http://host.docker.internal:11434/v1
MODEL_NAME=llama3.2
```

Then run the start command again. On Linux, Ollama must also listen outside of localhost (`OLLAMA_HOST=0.0.0.0`). I tested this code path against a small test server, not against a real model.

## Folder structure

```
src/
  gateway/     auth, rate limit, choosing a healthy API (proxy.ts)
  api/         job API, idempotency (jobs.ts), outbox relay, live feed (SSE)
  worker/      the saga (saga.ts) and the model (model.ts)
  projector/   fills the analytics tables from events
  ops/         demo tools: system map data, chaos, load, final check (check.ts)
  shared/      settings, logs, database schema, RabbitMQ, Redis, metrics, tracing
web/           React page
tests/         unit and integration tests
scripts/       the failure demo for the terminal and CI
docs/          architecture, concept, speech, recording plan, post
```

## Tests

```bash
npm test
```

GitHub Actions runs the type check, all tests, and the full failure demo on every push (`.github/workflows/tests.yml`).

## Known limits

- **Some parts have only one copy:** gateway, PostgreSQL, RabbitMQ, Redis. If one is down, part of the platform waits. See "Single points of failure" in [CONCEPT.md](docs/CONCEPT.md).
- **The model can run twice for one job.** The user pays once and sees one result, but the work is done twice. With a paid model API, the platform pays for both.
- **The ops service controls Docker.** It mounts the Docker socket, which gives full control of the machine. This is only for a laptop. The ports open only on `127.0.0.1`. Do not put it on a public server.
- **Demo sign-in has no password.** The API keys are fixed demo keys for simulated users.
- **Killed services do not restart by themselves.** This is on purpose, so you can see the crash. A real system restarts them.
- **Old outbox rows are never deleted.** A real system cleans them from time to time.
- **If Redis loses its last second of data,** the live page and the analytics can miss an event. Jobs and credits are safe, because they are in PostgreSQL.
- **No encryption or passwords between the services** for Redis and the internal HTTP calls. They are only in the private Docker network.
