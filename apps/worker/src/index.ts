import { Worker, type Job } from 'bullmq';
import { Api } from 'grammy';
import {
  config,
  logger,
  MESSAGES_QUEUE,
  MessageJobSchema,
  createRedisConnection,
  type MessageJob,
} from '@budget/shared';
import { createTextProvider } from './llm/provider.js';
import { createVoiceProvider } from './llm/whisper.js';
import { createVisionProvider } from './llm/gemini.js';
import { downloadTelegramFile } from './telegram/download.js';
import { handleMessage } from './processor.js';

/**
 * apps/worker: the BullMQ consumer. Phase 2 routes each TEXT message through the LLM pipeline
 * (pre-filter → classify → extract → validate → tenant-scoped transaction) and replies only on a
 * real transaction — the silence rule (Hard Rule #8). Voice/receipts join the same path in later
 * phases (architecture.md §4).
 */
const connection = createRedisConnection();

// Bot API client for sending replies + downloading voice files (no polling — server owns updates).
const telegram = new Api(config.BOT_TOKEN);
const provider = createTextProvider();
const voiceProvider = createVoiceProvider();
const visionProvider = createVisionProvider();
const downloadVoice = (fileId: string): Promise<Buffer> => downloadTelegramFile(fileId, telegram);
const downloadPhoto = (fileId: string): Promise<Buffer> => downloadTelegramFile(fileId, telegram);

const worker = new Worker<MessageJob>(
  MESSAGES_QUEUE,
  async (job: Job<MessageJob>) => {
    const data = MessageJobSchema.parse(job.data);
    logger.info(
      { jobId: job.id, updateId: data.updateId, chatId: data.chatId, source: data.source },
      'processing message',
    );
    await handleMessage(data, {
      provider,
      telegram,
      voiceProvider,
      downloadVoice,
      visionProvider,
      downloadPhoto,
    });
  },
  { connection, concurrency: 5 },
);

worker.on('completed', (job) => logger.info({ jobId: job.id }, 'job completed'));
worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'job failed'));

logger.info('worker started, waiting for jobs');

const shutdown = async (signal: string): Promise<void> => {
  logger.info({ signal }, 'shutting down worker');
  await worker.close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
