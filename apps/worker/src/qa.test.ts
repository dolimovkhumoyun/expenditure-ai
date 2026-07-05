import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QA_UNAVAILABLE, type MessageJob } from '@budget/shared';
import type { ChatTurn, TextLlmProvider } from './llm/provider.js';

/**
 * Q&A pipeline test (docs/llm-pipeline.md §6, docs/testing.md §1, §3). A mock `chatWithTools` drives the
 * tool-calling loop; the whitelisted tools run against an in-memory, per-chat store. Verifies: a tool
 * call is executed and its result feeds the final answer; the answer is sent; `qaRequests` is billed;
 * the fallback is sent when the loop yields nothing; and — critically — a tool can only ever read the
 * asking chat's rows, even when the model tries to pass a foreign `chatId` in the arguments (Hard Rule
 * #3 — `chatId` is injected by the runtime, never taken from LLM output).
 */

const CATEGORY_CODES = ['food', 'transport', 'other'];
const codeId = (code: string) => CATEGORY_CODES.indexOf(code) + 1;

interface Tx {
  categoryId: number;
  currency: string;
  amount: number;
  userId: bigint;
  status: string;
  type: string;
  txDate: Date;
}

const h = vi.hoisted(() => {
  const stores = new Map<string, { transactions: unknown[]; usage: unknown[] }>();
  const store = (chatId: bigint) => {
    const k = chatId.toString();
    let s = stores.get(k);
    if (!s) {
      s = { transactions: [], usage: [] };
      stores.set(k, s);
    }
    return s;
  };
  const reset = () => stores.clear();
  return { stores, store, reset };
});

vi.mock('@budget/db', () => {
  const inRange = (t: Tx, range: { from: Date; to: Date }) =>
    t.status === 'CONFIRMED' &&
    t.type === 'EXPENSE' &&
    t.txDate >= range.from &&
    t.txDate <= range.to;

  return {
    TxStatus: { PENDING: 'PENDING', CONFIRMED: 'CONFIRMED', DELETED: 'DELETED' },
    Source: { TEXT: 'TEXT', VOICE: 'VOICE', RECEIPT: 'RECEIPT' },
    getChat: vi.fn(async (chatId: bigint) => ({
      id: chatId,
      language: 'ru',
      defaultCurrency: 'UZS',
      timezone: 'Asia/Tashkent',
      status: 'ACTIVE',
    })),
    recordLlmUsage: vi.fn(async () => {}),
    ensureUser: vi.fn(async () => {}),
    forChat: vi.fn((chatId: bigint) => {
      const s = h.store(chatId);
      const txs = () => s.transactions as Tx[];
      return {
        chatId,
        categories: {
          listActive: async () =>
            CATEGORY_CODES.map((code) => ({ id: codeId(code), code, chatId })),
          findByCode: async (code: string) =>
            CATEGORY_CODES.includes(code) ? { id: codeId(code), code, chatId } : null,
        },
        transactions: {
          totalByCurrency: async (
            range: { from: Date; to: Date },
            filters: { categoryId?: number; userId?: bigint; currency?: string } = {},
          ) => {
            const byCur = new Map<string, number>();
            for (const t of txs()) {
              if (!inRange(t, range)) continue;
              if (filters.categoryId != null && t.categoryId !== filters.categoryId) continue;
              if (filters.userId != null && t.userId !== filters.userId) continue;
              if (filters.currency != null && t.currency !== filters.currency) continue;
              byCur.set(t.currency, (byCur.get(t.currency) ?? 0) + t.amount);
            }
            return [...byCur.entries()].map(([currency, total]) => ({
              currency,
              _sum: { amount: total },
            }));
          },
        },
        usage: {
          record: async (period: string, delta: unknown) => {
            s.usage.push({ period, delta });
          },
        },
      };
    }),
  };
});

const { handleMessage } = await import('./processor.js');

const NOW = () => new Date('2026-07-05T10:00:00Z');
const CHAT = -100n;
const OTHER = -200n;

function seed(chatId: bigint, tx: Partial<Tx> & { amount: number; categoryId: number }): void {
  h.store(chatId).transactions.push({
    currency: 'UZS',
    userId: 1n,
    status: 'CONFIRMED',
    type: 'EXPENSE',
    txDate: new Date('2026-07-03T12:00:00Z'),
    ...tx,
  });
}

/** A scripted provider: replays a queue of tool-turn results, one per `chatWithTools` call. */
function scriptedProvider(
  turns: Array<{
    content: string | null;
    toolCalls: { id: string; name: string; arguments: string }[];
  }>,
): {
  provider: TextLlmProvider;
  seen: ChatTurn[][];
} {
  const seen: ChatTurn[][] = [];
  let i = 0;
  const provider: TextLlmProvider = {
    classify: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
    extract: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
    chatWithTools: async (messages: ChatTurn[]) => {
      seen.push(structuredClone(messages));
      const turn = turns[Math.min(i, turns.length - 1)]!;
      i += 1;
      return { ...turn, usage: { inputTokens: 10, outputTokens: 5 } };
    },
  };
  return { provider, seen };
}

function fakeTelegram() {
  const sent: { chatId: number; text: string }[] = [];
  const actions: string[] = [];
  return {
    sent,
    actions,
    sendMessage: async (chatId: number, text: string) => {
      sent.push({ chatId, text });
    },
    sendChatAction: async (_chatId: number, action: string) => {
      actions.push(action);
    },
  };
}

function qaJob(chatId: bigint, text: string): MessageJob {
  return {
    updateId: 1,
    chatId: String(chatId),
    userId: '1',
    messageId: 7,
    source: 'QA',
    text,
    userName: 'Aziz',
  };
}

describe('Q&A tool-calling pipeline', () => {
  beforeEach(() => h.reset());

  it('runs a tool call and answers from its result, billing one qaRequest', async () => {
    seed(CHAT, { categoryId: codeId('food'), amount: 50000 });
    seed(CHAT, { categoryId: codeId('transport'), amount: 25000 });

    const { provider } = scriptedProvider([
      {
        content: null,
        toolCalls: [
          {
            id: 'c1',
            name: 'getTotal',
            arguments: JSON.stringify({ from: '2026-07-01', to: '2026-07-31', category: 'food' }),
          },
        ],
      },
      { content: 'На еду потрачено 50 000 UZS.', toolCalls: [] },
    ]);
    const tg = fakeTelegram();

    await handleMessage(qaJob(CHAT, 'сколько на еду в июле?'), {
      provider,
      telegram: tg,
      now: NOW,
    });

    expect(tg.sent).toHaveLength(1);
    expect(tg.sent[0]!.text).toBe('На еду потрачено 50 000 UZS.');
    // A question always replies, so the bot shows "typing…" while it works.
    expect(tg.actions).toContain('typing');

    const usage = h.store(CHAT).usage as { delta: { qaRequests?: number } }[];
    expect(usage).toHaveLength(1);
    expect(usage[0]!.delta.qaRequests).toBe(1);
  });

  it('injects the asking chatId — a foreign chatId in tool args cannot leak other chats (Hard Rule #3)', async () => {
    seed(CHAT, { categoryId: codeId('food'), amount: 50000 });
    seed(OTHER, { categoryId: codeId('food'), amount: 999999 });

    // The model tries to smuggle OTHER's chatId into the tool arguments; the runtime must ignore it.
    const toolResults: string[] = [];
    const provider: TextLlmProvider = {
      classify: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
      extract: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
      chatWithTools: async (messages: ChatTurn[]) => {
        const toolMsg = messages.find((m) => m.role === 'tool');
        if (toolMsg && 'content' in toolMsg) toolResults.push(toolMsg.content);
        if (!toolMsg) {
          return {
            content: null,
            toolCalls: [
              {
                id: 'c1',
                name: 'getTotal',
                arguments: JSON.stringify({
                  from: '2026-07-01',
                  to: '2026-07-31',
                  category: 'food',
                  chatId: String(OTHER),
                }),
              },
            ],
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        }
        return { content: 'done', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const tg = fakeTelegram();

    await handleMessage(qaJob(CHAT, 'сколько на еду?'), { provider, telegram: tg, now: NOW });

    // The tool saw only CHAT's rows (50 000), never OTHER's (999 999).
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]).toContain('50000');
    expect(toolResults[0]).not.toContain('999999');
  });

  it('ignores a non-numeric userId filter instead of crashing (e.g. "how much did I spend")', async () => {
    // The model answers "how much did I spend" by putting the sender's *name* in the userId filter.
    // BigInt('Aziz') used to throw ("Cannot convert Aziz to a BigInt") and fail the whole Q&A;
    // the tool must now ignore the bad filter and still total the chat's rows.
    seed(CHAT, { categoryId: codeId('food'), amount: 50000 });

    const toolResults: string[] = [];
    const provider: TextLlmProvider = {
      classify: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
      extract: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
      chatWithTools: async (messages: ChatTurn[]) => {
        const toolMsg = messages.find((m) => m.role === 'tool');
        if (toolMsg && 'content' in toolMsg) toolResults.push(toolMsg.content);
        if (!toolMsg) {
          return {
            content: null,
            toolCalls: [
              {
                id: 'c1',
                name: 'getTotal',
                arguments: JSON.stringify({ from: '2026-07-01', to: '2026-07-31', userId: 'Aziz' }),
              },
            ],
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        }
        return { content: 'Вы потратили 50 000 UZS.', toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const tg = fakeTelegram();

    await handleMessage(qaJob(CHAT, 'сколько я потратил в этом месяце?'), {
      provider,
      telegram: tg,
      now: NOW,
    });

    // The tool ran (no crash) and returned the chat total; the answer was sent.
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]).toContain('50000');
    expect(tg.sent[0]!.text).toBe('Вы потратили 50 000 UZS.');
  });

  it('sends the polite fallback when the loop yields no answer', async () => {
    const { provider } = scriptedProvider([{ content: '   ', toolCalls: [] }]);
    const tg = fakeTelegram();

    await handleMessage(qaJob(CHAT, 'привет'), { provider, telegram: tg, now: NOW });

    expect(tg.sent[0]!.text).toBe(QA_UNAVAILABLE.ru);
    // Still billed one qaRequest even with no answer.
    expect((h.store(CHAT).usage as { delta: { qaRequests?: number } }[])[0]!.delta.qaRequests).toBe(
      1,
    );
  });
});
