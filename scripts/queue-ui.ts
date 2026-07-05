/**
 * `pnpm queue:ui` — a standalone Bull Board dashboard for the `messages` queue (docs/phase6-testing.md).
 * A dev-only inspector: browse waiting / active / completed / failed jobs with their payloads, timings,
 * and failure reasons, and retry or remove them. Independent of the app servers — it only needs
 * REDIS_URL (loaded from .env by the npm script). Not for production use.
 */
import express from 'express';
import { Queue } from 'bullmq';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { MESSAGES_QUEUE, createRedisConnection } from '../packages/shared/src/queue.js';

const PORT = Number(process.env.QUEUE_UI_PORT ?? 3010);

const connection = createRedisConnection();
const queue = new Queue(MESSAGES_QUEUE, { connection });

const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/');
createBullBoard({ queues: [new BullMQAdapter(queue)], serverAdapter });

const app = express();
app.use('/', serverAdapter.getRouter());

const server = app.listen(PORT, () => {
  console.log(`Bull Board is up on http://localhost:${PORT}  (queue: "${MESSAGES_QUEUE}")`);
});

const shutdown = async (): Promise<void> => {
  server.close();
  await queue.close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
