/**
 * Short-lived correction reply-state (docs/llm-pipeline.md §7). When a user taps Fix, the bot posts a
 * "reply with the correction" prompt; we remember `promptMessageId → { txId, userId }` in Redis so the
 * user's reply-to can be routed to the right transaction. Keyed by chat + prompt message id (a prompt
 * lives in exactly one chat), TTL-bounded so stale prompts self-expire. Infra, not business logic.
 */
import { createRedisConnection } from '@budget/shared';

const redis = createRedisConnection();

/** Corrections must be answered within this window; after it the prompt is inert. */
const TTL_SECONDS = 600;

const key = (chatId: string, promptMessageId: number): string =>
  `corr:${chatId}:${promptMessageId}`;

/** Remember that a reply to `promptMessageId` corrects `txId`, and only from `userId`. */
export async function rememberCorrection(
  chatId: string,
  promptMessageId: number,
  txId: number,
  userId: string,
): Promise<void> {
  await redis.set(
    key(chatId, promptMessageId),
    JSON.stringify({ txId, userId }),
    'EX',
    TTL_SECONDS,
  );
}

/**
 * Consume the correction bound to `replyToMessageId` (single-use: GET+DEL). Returns the `txId` only
 * when the replier matches the user who tapped Fix; otherwise null (no pending correction / wrong user).
 */
export async function takeCorrection(
  chatId: string,
  replyToMessageId: number,
  userId: string,
): Promise<number | null> {
  const k = key(chatId, replyToMessageId);
  const raw = await redis.get(k);
  if (!raw) return null;
  await redis.del(k);
  try {
    const { txId, userId: owner } = JSON.parse(raw) as { txId: number; userId: string };
    return owner === userId ? txId : null;
  } catch {
    return null;
  }
}
