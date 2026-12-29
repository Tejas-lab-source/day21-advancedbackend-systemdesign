import amqplib, { type ConfirmChannel, type ChannelModel } from 'amqplib';
import { config } from './config.ts';
import { errorText, log } from './log.ts';
import type { JobMessage } from './types.ts';

export const JOBS_QUEUE = 'jobs';

export const JOBS_QUEUE_OPTIONS = {
  durable: true, // the queue stays after a broker restart
  arguments: {
    'x-queue-type': 'quorum', // messages are on disk, and the same code works on a 3-node cluster
    // RabbitMQ would drop a message after 20 returns. We count attempts in PostgreSQL instead,
    // because there we can also refund the credits.
    'x-delivery-limit': -1,
  },
};

/** Connects, and keeps reconnecting forever. `setup` runs after every (re)connect. */
export async function connectRabbit(setup: (connection: ChannelModel) => Promise<void>) {
  const connection = await amqplib.connect(`${config.rabbitUrl}?heartbeat=5`, { // notice a dead broker in seconds
    recovery: { waitForConnect: false, initialDelay: 200, maxDelay: 2000, setup },
  });
  connection.on('connect', () => log('connected to RabbitMQ'));
  connection.on('disconnect', () => log('RabbitMQ connection LOST, trying to reconnect'));
  connection.on('error', () => {}); // needed, or Node.js stops the process. "disconnect" already logs it.
  return connection;
}

/** Sends jobs and waits until RabbitMQ confirms it has them. */
export class JobPublisher {
  private channel: ConfirmChannel | undefined;

  async connect() {
    return connectRabbit(async (connection) => {
      const channel = await connection.createConfirmChannel();
      channel.on('error', (error) => log(`RabbitMQ channel error: ${errorText(error)}`));
      channel.on('close', () => { this.channel = undefined; });
      await channel.assertQueue(JOBS_QUEUE, JOBS_QUEUE_OPTIONS);
      this.channel = channel;
    });
  }

  async publish(messages: JobMessage[]) {
    const channel = this.channel;
    if (!channel) throw new Error('RabbitMQ is not connected');
    for (const message of messages) {
      channel.sendToQueue(JOBS_QUEUE, Buffer.from(JSON.stringify(message)), {
        persistent: true, // written to disk
        timestamp: Date.now(),
      });
    }
    // Never wait forever: the relay holds a database transaction during this call.
    await Promise.race([
      channel.waitForConfirms(),
      new Promise((_, reject) => setTimeout(reject, 5000, new Error('no confirm from RabbitMQ in 5 s')).unref()),
    ]);
  }
}
