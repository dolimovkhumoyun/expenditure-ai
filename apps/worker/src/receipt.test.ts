import { describe, it, expect, beforeEach, vi } from 'vitest';
import { RECEIPT_UNREADABLE, type MessageJob } from '@budget/shared';
import type { TextLlmProvider } from './llm/provider.js';
import type { VisionLlmProvider, ReceiptExtractInput } from './llm/gemini.js';

/**
 * Receipt pipeline test (docs/llm-pipeline.md §4, docs/testing.md §1). A fake `downloadPhoto` + mock
 * Gemini feed a chosen JSON into the vision path, verifying: a receipt lands as a RECEIPT-sourced row
 * with `rawText = null` and bumps the `receipts` counter (+ `transactions`); low confidence → PENDING;
 * a non-receipt photo (`is_receipt: false`) stays silent (Hard Rule #8) but is still billed; an
 * unreadable/garbage total → "unreadable" reply, no row; the caption is forwarded as a hint; and
 * missing deps / fileId drop the job without downloading. `@budget/db` is mocked in-memory.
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
    rawText: string | null;
    source: string;
    categoryId: number;
    amount: string;
    status: string;
    txDate: Date;
  }
  interface UsageEntry {
    period: string;
    delta: { transactions?: number; receipts?: number; costUsd?: number };
  }
  const stores = new Map<string, { transactions: Row[]; usage: UsageEntry[] }>();
  const state = { idSeq: 1 };
  const store = (chatId: bigint) => {
    const k = chatId.toString();
    let s = stores.get(k);
    if (!s) {
      s = { transactions: [], usage: [] };
      stores.set(k, s);
    }
    return s;
  };
  const reset = () => {
    stores.clear();
    state.idSeq = 1;
  };
  return { stores, state, store, reset };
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
    recordLlmUsage: vi.fn(async () => {}),
    ensureUser: vi.fn(async () => {}),
    forChat: vi.fn((chatId: bigint) => {
      const s = h.store(chatId);
      return {
        chatId,
        members: { ensure: async () => {} },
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
        },
        usage: {
          record: async (period: string, delta: unknown) => {
            s.usage.push({ period, delta } as never);
          },
        },
      };
    }),
  };
});

// Import after the mock is registered.
const { handleMessage } = await import('./processor.js');

const NOW = () => new Date('2026-07-05T10:00:00Z');
const CHAT = -1000000000010n;

/** Text provider — never exercised by the receipt path, but required by ProcessorDeps. */
function textProvider(): TextLlmProvider {
  return {
    classify: async () => ({ content: '{"is_transaction":true}', usage: { inputTokens: 0, outputTokens: 0 } }),
    extract: async () => ({ content: '{}', usage: { inputTokens: 0, outputTokens: 0 } }),
    chatWithTools: async () => ({ content: 'ok', toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } }),
  };
}

/** Mock Gemini returning a chosen JSON string; captures the input it was called with. */
function visionProviderReturning(json: string) {
  const calls: { count: number; last?: ReceiptExtractInput } = { count: 0 };
  const provider: VisionLlmProvider = {
    extractReceipt: async (input: ReceiptExtractInput) => {
      calls.count++;
      calls.last = input;
      return { content: json, usage: { inputTokens: 800, outputTokens: 40 } };
    },
  };
  return { provider, calls };
}

/** Mock Gemini that throws (transient API/download failure). */
function visionProviderThrowing() {
  const provider: VisionLlmProvider = {
    extractReceipt: async () => {
      throw new Error('gemini 503');
    },
  };
  return { provider };
}

function downloadSpy() {
  const calls = { count: 0 };
  const fn = async (): Promise<Buffer> => {
    calls.count++;
    return Buffer.from('fake-jpeg');
  };
  return { fn, calls };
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

const RECEIPT_JSON = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    is_receipt: true,
    amount: 84000,
    currency: 'UZS',
    type: 'EXPENSE',
    category: 'food',
    merchant: 'Korzinka',
    date: '2026-07-04',
    description: 'non, sut, tvorog',
    confidence: 0.9,
    ...overrides,
  });

function receiptJob(messageId: number, caption?: string): MessageJob {
  return {
    updateId: messageId,
    chatId: CHAT.toString(),
    userId: '42',
    messageId,
    source: 'RECEIPT',
    userName: 'Aziz',
    fileId: `file-${messageId}`,
    ...(caption ? { text: caption } : {}),
  };
}

const baseDeps = (over: Partial<Parameters<typeof handleMessage>[1]>) => ({
  provider: textProvider(),
  telegram: fakeTelegram(),
  now: NOW,
  ...over,
});

beforeEach(() => h.reset());

describe('handleMessage — receipt pipeline', () => {
  it('stores a RECEIPT row with rawText=null and records both receipts and transactions', async () => {
    const { provider: vision, calls } = visionProviderReturning(RECEIPT_JSON());
    const tg = fakeTelegram();
    await handleMessage(
      receiptJob(1, 'restoran'),
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: downloadSpy().fn }),
    );

    const rows = h.store(CHAT).transactions.filter((t) => t.rawMessageId === 1n);
    expect(rows.length).toBe(1);
    expect(rows[0]!.source).toBe('RECEIPT');
    expect(rows[0]!.rawText).toBe(null);
    expect(Number(rows[0]!.amount)).toBe(84000);
    expect(rows[0]!.status).toBe('CONFIRMED');
    expect(tg.sent[0]!.text.startsWith('✅')).toBe(true);
    // "typing…" is shown during the slow download + Gemini vision step.
    expect(tg.actions).toContain('typing');

    const receipts = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.receipts ?? 0), 0);
    const transactions = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.transactions ?? 0), 0);
    expect(receipts).toBe(1);
    expect(transactions).toBe(1);

    // Caption is forwarded to Gemini as a hint.
    expect(calls.last?.caption).toBe('restoran');
  });

  it('stores PENDING when confidence is below the threshold', async () => {
    const { provider: vision } = visionProviderReturning(RECEIPT_JSON({ confidence: 0.4 }));
    const tg = fakeTelegram();
    await handleMessage(
      receiptJob(2),
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: downloadSpy().fn }),
    );

    const rows = h.store(CHAT).transactions.filter((t) => t.rawMessageId === 2n);
    expect(rows[0]!.status).toBe('PENDING');
    expect(tg.sent[0]!.text.startsWith('🤔')).toBe(true);
  });

  it('stays silent on a non-receipt photo but still bills the receipts counter (Hard Rule #8)', async () => {
    const { provider: vision } = visionProviderReturning(
      JSON.stringify({ is_receipt: false, amount: 0.01, confidence: 0 }),
    );
    const tg = fakeTelegram();
    await handleMessage(
      receiptJob(3),
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: downloadSpy().fn }),
    );

    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent.length).toBe(0);
    const receipts = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.receipts ?? 0), 0);
    expect(receipts).toBe(1);
  });

  it('replies "unreadable" and stores no row when a receipt total fails validation', async () => {
    const { provider: vision } = visionProviderReturning(
      JSON.stringify({ is_receipt: true, amount: -5, currency: 'XXX' }),
    );
    const tg = fakeTelegram();
    await handleMessage(
      receiptJob(4),
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: downloadSpy().fn }),
    );

    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent[0]!.text).toBe(RECEIPT_UNREADABLE.ru);
    const receipts = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.receipts ?? 0), 0);
    expect(receipts).toBe(1);
  });

  it('replies "unreadable" when the vision call throws', async () => {
    const { provider: vision } = visionProviderThrowing();
    const tg = fakeTelegram();
    await handleMessage(
      receiptJob(5),
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: downloadSpy().fn }),
    );

    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent[0]!.text).toBe(RECEIPT_UNREADABLE.ru);
  });

  it('drops the job without downloading when vision deps are missing', async () => {
    const dl = downloadSpy();
    const tg = fakeTelegram();
    await handleMessage(receiptJob(6), baseDeps({ telegram: tg, downloadPhoto: dl.fn }));

    expect(dl.calls.count).toBe(0);
    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent.length).toBe(0);
  });

  it('drops the job when the photo fileId is absent', async () => {
    const { provider: vision, calls } = visionProviderReturning(RECEIPT_JSON());
    const dl = downloadSpy();
    const tg = fakeTelegram();
    const job = receiptJob(7);
    delete job.fileId;
    await handleMessage(
      job,
      baseDeps({ telegram: tg, visionProvider: vision, downloadPhoto: dl.fn }),
    );

    expect(dl.calls.count).toBe(0);
    expect(calls.count).toBe(0);
    expect(h.store(CHAT).transactions.length).toBe(0);
  });
});
