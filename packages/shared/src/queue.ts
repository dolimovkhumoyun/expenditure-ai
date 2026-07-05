import { z } from 'zod';
import { Redis, type RedisOptions } from 'ioredis';
import { config } from './config.js';

/**
 * Shared BullMQ contract. The producer (apps/server) and consumer (apps/worker) both import the
 * queue name, the job payload schema, and the Redis connection factory from here so the contract
 * lives in exactly one place.
 */

/** Name of the queue carrying inbound Telegram messages to the worker pipeline. */
export const MESSAGES_QUEUE = 'messages' as const;

/**
 * How the worker should process an inbound update. `TEXT`/`VOICE`/`RECEIPT` are ingestion sources that
 * map to the Prisma `Source` enum and can create a transaction; `QA` is a processing-only marker (a
 * spending question routed to the tool-calling loop) — it never stores a transaction, so it has no
 * corresponding storage `Source` (docs/llm-pipeline.md §6).
 */
export const MessageSource = z.enum(['TEXT', 'VOICE', 'RECEIPT', 'QA']);
export type MessageSource = z.infer<typeof MessageSource>;

/**
 * Payload enqueued for each processable Telegram update. `chatId`/`userId` are BigInt in Telegram;
 * carried as strings across the queue (JSON-safe) and parsed to BigInt in the worker/DB layer.
 */
export const MessageJobSchema = z.object({
  updateId: z.number().int(),
  chatId: z.string().regex(/^-?\d+$/),
  userId: z.string().regex(/^-?\d+$/),
  messageId: z.number().int(),
  source: MessageSource.default('TEXT'),
  /**
   * Raw message text; kept out of logs (Hard Rule #10). Absent for voice/photo-only messages — for
   * VOICE it is absent on enqueue and the worker fills it with the Whisper transcript.
   */
  text: z.string().optional(),
  /** Sender's first name — fed to the classifier/extractor prompts as context, never logged. */
  userName: z.string().optional(),
  /** Telegram `file_id` of a voice note; the worker downloads + transcribes it (VOICE only). */
  fileId: z.string().optional(),
  /** Voice-note length in seconds — folded into `voiceMinutes` usage accounting (VOICE only). */
  voiceDuration: z.number().int().optional(),
  /**
   * When set, `text` is a correction to this existing transaction (Fix / PENDING-Edit flow,
   * docs/llm-pipeline.md §7): the worker re-extracts and updates that row instead of creating one.
   */
  correctionTxId: z.number().int().optional(),
});

export type MessageJob = z.infer<typeof MessageJobSchema>;

/** BullMQ requires `maxRetriesPerRequest: null` on its Redis connection. */
export function createRedisConnection(overrides: RedisOptions = {}): Redis {
  return new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    ...overrides,
  });
}
