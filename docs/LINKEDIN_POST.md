🚀 Day 21/21 (Advanced Backend & System Design) — Final Distributed System → Distributed AI Platform

Problem:
You pay for an AI job. In the middle, the server crashes. Is the job lost? Did you pay twice?

Browser → Gateway → API → PostgreSQL (job + outbox)
              ↓
          RabbitMQ → Workers
              ↓
Redis Stream → live page + analytics

How it works:
1. The job and its message are saved in one transaction (outbox). Only then the user gets "202 Accepted".
2. A worker confirms a job only after the result is saved. If the worker dies, RabbitMQ gives the job to another one.
3. Each job is a saga: reserve credits, run the model, save the result. If the model fails, the credits come back.
4. Every new attempt gets a higher number. An old, slow worker can't overwrite a newer result (fencing).
5. Live updates continue from the last event ID, even on a different API server.

Definitions:
• Outbox: a table of messages, saved together with the data, sent later
• Saga: steps with an undo step for each one that needs it
• Idempotent: doing it twice gives the same result as doing it once
• At-least-once: a message is never dropped, but it can arrive twice

The Project:
A platform for AI jobs with 2 API servers and 3 workers. Node.js, TypeScript, PostgreSQL, RabbitMQ, Redis, React and Docker. The AI model is simulated. The crashes are real: under load I kill a worker, restart the broker and stop one API. Then a check looks at every job.

Real logs from my run:
[FINAL] 07:32:52.388 ops       | DEMO killing worker-1 (SIGKILL) with about 4 job(s) in its hands
[FINAL] 07:32:53.248 worker-3  corr=7b38ee4b | job 14ef063a was started before, this is attempt 2
[FINAL] 07:33:01.483 api-1     | outbox: RabbitMQ is back, sent 24 waiting message(s)
[FINAL] 07:33:28.075 ops       | CHECK PASSED: 120 accepted = 105 completed + 15 failed and refunded

What I learned: you can't stop failures, but you can make it safe to try again.

💼 Open to Backend & Distributed Systems opportunities

Code -> https://github.com/Tejas-lab-source/day21-advancedbackend-systemdesign

#Backend #SystemDesign #DistributedSystems #NodeJS #RabbitMQ #PostgreSQL
