import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MessageJob } from '@budget/shared';
import { messageFixtures, type MessageFixture } from '../../../tests/fixtures/messages.js';
import type { TextLlmProvider } from './llm/provider.js';

/**
 * Pipeline plumbing test (docs/testing.md §1, §3). A mocked provider returns canned classify/extract
 * output per fixture, so this verifies the worker turns model output into correctly-scoped rows,
 * honors the silence rule, is idempotent, and never crosses tenants — not the LLM's quality
 * (that's `pnpm eval`). `@budget/db` is mocked with an in-memory per-chat store.
 */

const CATEGORY_CODES = [
  'food',
  'transport',
  'utilities',
  'health',
  'education',
  'household',
  'clothing',
  'gifts',
  'debt',
  'entertainment',
  'other',
];

const h = vi.hoisted(() => {
  interface Row {
    id: number;
    chatId: bigint;
    rawMessageId: bigint;
    categoryId: number;
    amount: string;
    status: string;
    txDate: Date;
  }
  const stores = new Map<
    string,
    { transactions: Row[]; usage: unknown[]; llmUsage: unknown[]; members: bigint[] }
  >();
  const state = { idSeq: 1 };
  /** Global `User` rows registered via `ensureUser` (keyed by Telegram id) — not tenant-scoped. */
  const users = new Map<string, { firstName: string }>();
  const store = (chatId: bigint) => {
    const k = chatId.toString();
    let s = stores.get(k);
    if (!s) {
      s = { transactions: [], usage: [], llmUsage: [], members: [] };
      stores.set(k, s);
    }
    return s;
  };
  const reset = () => {
    stores.clear();
    users.clear();
    state.idSeq = 1;
  };
  return { stores, state, users, store, reset };
});

vi.mock('@budget/db', () => {
  class PrismaClientKnownRequestError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  const codeId = (code: string) => CATEGORY_CODES.indexOf(code) + 1;
  return {
    Prisma: { PrismaClientKnownRequestError },
    TxStatus: { PENDING: 'PENDING', CONFIRMED: 'CONFIRMED', DELETED: 'DELETED' },
    Source: { TEXT: 'TEXT', VOICE: 'VOICE', RECEIPT: 'RECEIPT' },
    getChat: vi.fn(async (chatId: bigint) => ({
      id: chatId,
      language: 'ru',
      defaultCurrency: 'UZS',
      timezone: 'Asia/Tashkent',
      status: 'ACTIVE',
    })),
    // Per-operation LLM telemetry (Phase 7) — best-effort, records to its own store for assertions.
    recordLlmUsage: vi.fn(async (chatId: bigint, entry: unknown) => {
      h.store(chatId).llmUsage.push(entry);
    }),
    // Global User upsert (FK target for Transaction/ChatMember) — records for assertions.
    ensureUser: vi.fn(async (user: { id: bigint; firstName: string }) => {
      h.users.set(user.id.toString(), { firstName: user.firstName });
    }),
    forChat: vi.fn((chatId: bigint) => {
      const s = h.store(chatId);
      return {
        chatId,
        members: {
          ensure: async (userId: bigint) => {
            if (!s.members.includes(userId)) s.members.push(userId);
          },
        },
        categories: {
          listActive: async () =>
            CATEGORY_CODES.map((code) => ({ id: codeId(code), code, chatId })),
          findByCode: async (code: string) =>
            CATEGORY_CODES.includes(code) ? { id: codeId(code), code, chatId } : null,
        },
        transactions: {
          create: async (data: { rawMessageId: bigint; txDate: Date; status: string }) => {
            if (s.transactions.some((t) => t.rawMessageId === data.rawMessageId)) {
              throw new PrismaClientKnownRequestError('duplicate', 'P2002');
            }
            const tx = { id: h.state.idSeq++, chatId, ...data, txDate: new Date(data.txDate) };
            s.transactions.push(tx as never);
            return tx;
          },
          applyCorrection: async (id: number, data: Record<string, unknown>) => {
            const t = s.transactions.find((r) => r.id === id);
            if (!t) return { count: 0 };
            Object.assign(t, data);
            return { count: 1 };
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

// Import after the mock is registered.
const { handleMessage } = await import('./processor.js');

const NOW = () => new Date('2026-07-05T10:00:00Z');

function mockProvider(fx: MessageFixture): TextLlmProvider {
  return {
    classify: async () => ({
      content: JSON.stringify({ is_transaction: fx.expect !== null }),
      usage: { inputTokens: 5, outputTokens: 2 },
    }),
    extract: async () => {
      const e = fx.expect!;
      return {
        content: JSON.stringify({
          amount: e.amount,
          currency: e.currency,
          type: e.type,
          category: e.category,
          merchant: null,
          date: '2026-07-05',
          description: fx.text.slice(0, 40),
          confidence: e.confidence,
        }),
        usage: { inputTokens: 20, outputTokens: 15 },
      };
    },
    chatWithTools: async () => ({
      content: 'ok',
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    }),
  };
}

function fakeTelegram() {
  const sent: Array<{ chatId: number; text: string }> = [];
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

function jobFor(fx: MessageFixture, chatId: bigint, messageId: number): MessageJob {
  return {
    updateId: messageId,
    chatId: chatId.toString(),
    userId: '42',
    messageId,
    source: 'TEXT',
    text: fx.text,
    userName: 'Aziz',
  };
}

const CHAT_A = -1000000000001n;
const CHAT_B = -1000000000002n;

beforeEach(() => h.reset());

describe('handleMessage — text pipeline', () => {
  it('extracts positives into Postgres-shaped rows and stays silent on negatives (≥90%)', async () => {
    let pass = 0;
    for (const [i, fx] of messageFixtures.entries()) {
      const messageId = i + 1;
      const tg = fakeTelegram();
      await handleMessage(jobFor(fx, CHAT_A, messageId), {
        provider: mockProvider(fx),
        telegram: tg,
        now: NOW,
      });
      const rows = h.store(CHAT_A).transactions.filter((t) => t.rawMessageId === BigInt(messageId));

      if (fx.expect === null) {
        if (rows.length === 0 && tg.sent.length === 0) pass++;
      } else if (rows.length === 1) {
        const t = rows[0]!;
        const amountOk = Number(t.amount) === fx.expect.amount;
        const categoryOk = t.categoryId === CATEGORY_CODES.indexOf(fx.expect.category) + 1;
        const pending = fx.expect.confidence < 0.7;
        const statusOk = t.status === (pending ? 'PENDING' : 'CONFIRMED');
        if (amountOk && categoryOk && statusOk && tg.sent.length === 1) pass++;
      }
    }
    expect(pass / messageFixtures.length).toBeGreaterThanOrEqual(0.9);
  });

  it('shows "typing…" for a transaction but stays fully silent on non-transactions (Hard Rule #8)', async () => {
    const positive = messageFixtures.find((f) => f.expect !== null)!;
    const negative = messageFixtures.find((f) => f.expect === null)!;

    const txTg = fakeTelegram();
    await handleMessage(jobFor(positive, CHAT_A, 101), {
      provider: mockProvider(positive),
      telegram: txTg,
      now: NOW,
    });
    // A confirmed transaction replies, so typing is shown (only after the classify gate passes).
    expect(txTg.sent.length).toBe(1);
    expect(txTg.actions).toContain('typing');

    const chatterTg = fakeTelegram();
    await handleMessage(jobFor(negative, CHAT_B, 102), {
      provider: mockProvider(negative),
      telegram: chatterTg,
      now: NOW,
    });
    // Ordinary chatter: no reply and — critically — no typing bubble either.
    expect(chatterTg.sent.length).toBe(0);
    expect(chatterTg.actions).toHaveLength(0);
  });

  it('registers the payer (User + ChatMember) before insert so a new group member never trips the FK', async () => {
    const fx = messageFixtures.find((f) => f.expect !== null)!;
    // A member who was never onboarded (not the bot-adder) sends their first expense.
    const job: MessageJob = { ...jobFor(fx, CHAT_A, 200), userId: '777', userName: 'Malika' };

    await handleMessage(job, { provider: mockProvider(fx), telegram: fakeTelegram(), now: NOW });

    // The global User row was upserted with their name, the ChatMember was ensured, and the row stored.
    expect(h.users.get('777')).toEqual({ firstName: 'Malika' });
    expect(h.store(CHAT_A).members).toContain(777n);
    expect(h.store(CHAT_A).transactions.filter((t) => t.rawMessageId === 200n).length).toBe(1);
  });

  it('keeps two chats fully isolated (no cross-contamination)', async () => {
    const positives = messageFixtures.filter((f) => f.expect !== null);
    for (const [i, fx] of positives.entries()) {
      const messageId = i + 1;
      await handleMessage(jobFor(fx, CHAT_A, messageId), {
        provider: mockProvider(fx),
        telegram: fakeTelegram(),
        now: NOW,
      });
      await handleMessage(jobFor(fx, CHAT_B, messageId), {
        provider: mockProvider(fx),
        telegram: fakeTelegram(),
        now: NOW,
      });
    }
    const a = h.store(CHAT_A).transactions;
    const b = h.store(CHAT_B).transactions;
    expect(a.length).toBe(positives.length);
    expect(b.length).toBe(positives.length);
    expect(a.every((t) => t.chatId === CHAT_A)).toBe(true);
    expect(b.every((t) => t.chatId === CHAT_B)).toBe(true);
  });

  it('is idempotent — the same update twice yields one row and one reply', async () => {
    const fx = messageFixtures.find((f) => f.expect !== null)!;
    const job = jobFor(fx, CHAT_A, 7);
    const first = fakeTelegram();
    const second = fakeTelegram();
    await handleMessage(job, { provider: mockProvider(fx), telegram: first, now: NOW });
    await handleMessage(job, { provider: mockProvider(fx), telegram: second, now: NOW });

    expect(h.store(CHAT_A).transactions.filter((t) => t.rawMessageId === 7n).length).toBe(1);
    expect(first.sent.length).toBe(1);
    expect(second.sent.length).toBe(0); // duplicate → silence
  });

  it('applies a correction to the existing row instead of creating a new one', async () => {
    // Seed a transaction through the normal path.
    const fx = messageFixtures.find((f) => f.expect !== null)!;
    await handleMessage(jobFor(fx, CHAT_A, 10), {
      provider: mockProvider(fx),
      telegram: fakeTelegram(),
      now: NOW,
    });
    const seeded = h.store(CHAT_A).transactions.find((t) => t.rawMessageId === 10n)!;
    const rowCountBefore = h.store(CHAT_A).transactions.length;

    // A correction job re-extracts the reply and overwrites that row.
    const corrFx: MessageFixture = {
      text: '30000 transport',
      lang: 'en',
      expect: {
        amount: 30000,
        currency: 'UZS',
        type: 'EXPENSE',
        category: 'transport',
        confidence: 0.95,
      },
    };
    const tg = fakeTelegram();
    await handleMessage(
      { ...jobFor(corrFx, CHAT_A, 11), correctionTxId: seeded.id },
      { provider: mockProvider(corrFx), telegram: tg, now: NOW },
    );

    expect(h.store(CHAT_A).transactions.length).toBe(rowCountBefore); // no new row
    const updated = h.store(CHAT_A).transactions.find((t) => t.id === seeded.id)!;
    expect(Number(updated.amount)).toBe(30000);
    expect(updated.categoryId).toBe(CATEGORY_CODES.indexOf('transport') + 1);
    expect(updated.status).toBe('CONFIRMED');
    expect(tg.sent.length).toBe(1);
    expect(tg.sent[0]!.text.startsWith('✅')).toBe(true);

    // An edit must not bump the transactions counter (it's not a new entry).
    const lastUsage = h.store(CHAT_A).usage.at(-1) as { delta: { transactions?: number } };
    expect(lastUsage.delta.transactions).toBeUndefined();
  });

  it('replies with a parse error when extraction never validates', async () => {
    const badProvider: TextLlmProvider = {
      classify: async () => ({
        content: '{"is_transaction": true}',
        usage: { inputTokens: 5, outputTokens: 2 },
      }),
      extract: async () => ({
        content: 'not json at all',
        usage: { inputTokens: 20, outputTokens: 1 },
      }),
      chatWithTools: async () => ({
        content: 'ok',
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
      }),
    };
    const tg = fakeTelegram();
    await handleMessage(jobFor({ text: 'taxi 25000', lang: 'en', expect: null }, CHAT_A, 3), {
      provider: badProvider,
      telegram: tg,
      now: NOW,
    });
    expect(h.store(CHAT_A).transactions.length).toBe(0);
    expect(tg.sent.length).toBe(1);
  });
});
