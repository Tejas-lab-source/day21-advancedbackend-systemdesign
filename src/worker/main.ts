// A worker takes jobs from RabbitMQ and runs the saga. Start more workers to finish more jobs per second.
import type { Channel, ConsumeMessage } from 'amqplib';
import { config } from '../shared/config.ts';
import { prepareDatabase } from '../shared/db.ts';
import { errorText, log, sleep } from '../shared/log.ts';
import { jobsHandled, jobsInFlight, traffic } from '../shared/metrics.ts';
import { connectRabbit, JOBS_QUEUE, JOBS_QUEUE_OPTIONS } from '../shared/rabbit.ts';
import { createRedis } from '../shared/redis.ts';
import { createServer, start } from '../shared/service.ts';
import { saveSpan } from '../shared/trace.ts';
import type { JobMessage } from '../shared/types.ts';
import { runJob } from './saga.ts';

await prepareDatabase();
const redis = createRedis();
await redis.connect();

let channel: Channel | undefined;
let inFlight = 0;
let stopping = false;

await connectRabbit(async (connection) => {
  const newChannel = await connection.createChannel();
  newChannel.on('error', (error) => log(`RabbitMQ channel error: ${errorText(error)}`));
  await newChannel.assertQueue(JOBS_QUEUE, JOBS_QUEUE_OPTIONS);
  // RabbitMQ gives this worker only as many jobs as it can run now. The rest stay for the other workers.
  await newChannel.prefetch(config.workerConcurrency);
  await newChannel.consume(JOBS_QUEUE, (message) => { if (message) void handle(newChannel, message); }, {
    consumerTag: config.service,
  });
  channel = newChannel;
});

async function handle(from: Channel, message: ConsumeMessage) {
  const { jobId, correlationId } = JSON.parse(message.content.toString()) as JobMessage;
  const again = message.fields.redelivered ? ' (delivered again)' : '';
  log(`took job ${jobId.slice(0, 8)} from the queue${again}`, correlationId);
  saveSpan(redis, correlationId, 'wait in queue', message.properties.timestamp);
  traffic.inc({ from: 'rabbitmq', to: config.service });
  jobsInFlight.set(++inFlight);
  try {
    const outcome = await runJob(jobId, redis);
    if (outcome === 'already finished') log(`job ${jobId.slice(0, 8)} is already finished, skipping the copy`, correlationId);
    jobsHandled.inc({ outcome });
    // Only now does RabbitMQ delete the message. If we die before this line, another worker gets the job.
    confirm(() => from.ack(message), correlationId);
  } catch (error) {
    log(`job ${jobId.slice(0, 8)} could not run (${errorText(error)}), giving it back to the queue`, correlationId);
    await sleep(1000); // do not run in a hot loop while the database is down
    confirm(() => from.nack(message), correlationId);
  } finally {
    jobsInFlight.set(--inFlight);
  }
}

/** The channel may be gone because RabbitMQ restarted. Then the job comes again, and that is safe. */
function confirm(action: () => void, correlationId: string) {
  try {
    action();
  } catch {
    log('could not confirm, the connection is gone. RabbitMQ will send this job again', correlationId);
  }
}

const app = createServer();
await start(app, async () => {
  if (stopping) return;
  stopping = true;
  await channel?.cancel(config.service).catch(() => {}); // take no new jobs
  for (let waited = 0; inFlight > 0 && waited < 8000; waited += 100) await sleep(100); // finish the current ones
});
