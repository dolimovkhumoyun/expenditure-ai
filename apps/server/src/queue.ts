import { Queue } from 'bullmq';
import { MESSAGES_QUEUE, createRedisConnection, type MessageJob } from '@budget/shared';

/**
 * Producer side of the message queue. The webhook/bot glue enqueues jobs here; all heavy work
 * happens in apps/worker (architecture.md §4). The queue name and payload shape come from the
 * shared contract so producer and consumer never drift.
 */
const connection = createRedisConnection();

export const messagesQueue = new Queue<MessageJob>(MESSAGES_QUEUE, { connection });

export async function enqueueMessage(job: MessageJob): Promise<void> {
  await messagesQueue.add('message', job, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  });
}
