/**
 * "Typing…" indicator (UX feedback). The worker owns all the request latency (LLM classify/extract,
 * Whisper, Gemini vision, the Q&A loop), so it drives an accurate chat action for the whole processing
 * window. Telegram chat actions auto-expire after ~5s, so the indicator is refreshed on a timer for the
 * longer paths. Best-effort throughout: a `sendChatAction` failure (e.g. the bot lacks permission) must
 * never fail the job. Callers scope this to respect the Silence rule (Hard Rule #8) — see `processor.ts`.
 */
import { config } from '@budget/shared';
import type { TelegramSender } from './processor.js';

/** Below Telegram's ~5s chat-action expiry, so the indicator never visibly flickers off mid-work. */
const TYPING_REFRESH_MS = 4500;

/** Run `fn` while showing "typing…" in `chatId`, clearing the indicator when it settles. */
export async function withTyping<T>(
  telegram: Pick<TelegramSender, 'sendChatAction'>,
  chatId: number,
  fn: () => Promise<T>,
): Promise<T> {
  if (!config.SHOW_TYPING_INDICATOR) return fn();
  const ping = () => telegram.sendChatAction(chatId, 'typing').catch(() => undefined);
  await ping();
  const timer = setInterval(ping, TYPING_REFRESH_MS);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}
