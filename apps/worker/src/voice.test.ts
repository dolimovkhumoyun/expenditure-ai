import { describe, it, expect, beforeEach, vi } from 'vitest';
import { config, VOICE_UNCLEAR, type MessageJob } from '@budget/shared';
import type { TextLlmProvider } from './llm/provider.js';
import type { VoiceLlmProvider } from './llm/whisper.js';

/**
 * Voice pipeline test (docs/llm-pipeline.md §5, docs/testing.md §1). A fake `downloadVoice` + mock
 * Whisper feed a chosen transcript into the shared classify → extract → store path, so this verifies:
 * a transcript lands as a VOICE-sourced row with the transcript in `rawText`; `voiceMinutes` is always
 * recorded; empty audio replies "unclear" without a row; a non-transaction transcript stays silent
 * (Hard Rule #8); and the over-cap backstop drops the job. `@budget/db` is mocked in-memory.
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
    delta: { transactions?: number; voiceMinutes?: number; costUsd?: number };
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
const CHAT = -1000000000009n;

/** Text provider whose classify verdict and extraction are fixed per test. */
function textProvider(isTx: boolean, category = 'transport', amount = 25000): TextLlmProvider {
  return {
    classify: async () => ({
      content: JSON.stringify({ is_transaction: isTx }),
      usage: { inputTokens: 5, outputTokens: 2 },
    }),
    extract: async () => ({
      content: JSON.stringify({
        amount,
        currency: 'UZS',
        type: 'EXPENSE',
        category,
        merchant: null,
        date: '2026-07-05',
        description: 'voice',
        confidence: 0.95,
      }),
      usage: { inputTokens: 20, outputTokens: 15 },
    }),
    chatWithTools: async () => ({
      content: 'ok',
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
    }),
  };
}

/** Mock Whisper returning a chosen transcript; tracks how many times it ran. */
function voiceProviderReturning(text: string) {
  const calls = { count: 0 };
  const provider: VoiceLlmProvider = {
    transcribe: async () => {
      calls.count++;
      return { text };
    },
  };
  return { provider, calls };
}

function downloadSpy() {
  const calls = { count: 0 };
  const fn = async (): Promise<Buffer> => {
    calls.count++;
    return Buffer.from('fake-ogg');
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

function voiceJob(messageId: number, duration: number): MessageJob {
  return {
    updateId: messageId,
    chatId: CHAT.toString(),
    userId: '42',
    messageId,
    source: 'VOICE',
    userName: 'Aziz',
    fileId: `file-${messageId}`,
    voiceDuration: duration,
  };
}

beforeEach(() => h.reset());

describe('handleMessage — voice pipeline', () => {
  it('transcribes then stores a VOICE row with the transcript in rawText + records voiceMinutes', async () => {
    const transcript = 'kecha taksi 25000';
    const { provider: voice } = voiceProviderReturning(transcript);
    const tg = fakeTelegram();
    await handleMessage(voiceJob(1, 30), {
      provider: textProvider(true),
      telegram: tg,
      voiceProvider: voice,
      downloadVoice: downloadSpy().fn,
      now: NOW,
    });

    const rows = h.store(CHAT).transactions.filter((t) => t.rawMessageId === 1n);
    expect(rows.length).toBe(1);
    expect(rows[0]!.source).toBe('VOICE');
    expect(rows[0]!.rawText).toBe(transcript);
    expect(Number(rows[0]!.amount)).toBe(25000);
    expect(tg.sent.length).toBe(1);
    expect(tg.sent[0]!.text.startsWith('✅')).toBe(true);
    // "typing…" is shown during the slow download + transcription step.
    expect(tg.actions).toContain('typing');

    const voiceMinutes = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.voiceMinutes ?? 0), 0);
    expect(voiceMinutes).toBeCloseTo(0.5); // 30s
  });

  it('replies "unclear" and stores no row when transcription is empty, but still bills voiceMinutes', async () => {
    const { provider: voice } = voiceProviderReturning('   '); // silence/music → blank
    const tg = fakeTelegram();
    await handleMessage(voiceJob(2, 12), {
      provider: textProvider(true),
      telegram: tg,
      voiceProvider: voice,
      downloadVoice: downloadSpy().fn,
      now: NOW,
    });

    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent.length).toBe(1);
    expect(tg.sent[0]!.text).toBe(VOICE_UNCLEAR.ru); // getChat mock → language 'ru'
    const voiceMinutes = h.store(CHAT).usage.reduce((m, u) => m + (u.delta.voiceMinutes ?? 0), 0);
    expect(voiceMinutes).toBeCloseTo(0.2); // 12s
  });

  it('stays silent on a non-transaction transcript (classify gate, Hard Rule #8)', async () => {
    const { provider: voice } = voiceProviderReturning('menda 1000 ta kitob bor');
    const tg = fakeTelegram();
    await handleMessage(voiceJob(3, 20), {
      provider: textProvider(false), // classifier says not a transaction
      telegram: tg,
      voiceProvider: voice,
      downloadVoice: downloadSpy().fn,
      now: NOW,
    });

    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(tg.sent.length).toBe(0); // no reply, no reaction
  });

  it('drops an over-cap voice note without downloading or transcribing (defensive backstop)', async () => {
    const { provider: voice, calls: transcribeCalls } = voiceProviderReturning('kecha taksi 25000');
    const dl = downloadSpy();
    const tg = fakeTelegram();
    await handleMessage(voiceJob(4, config.VOICE_MAX_SECONDS + 1), {
      provider: textProvider(true),
      telegram: tg,
      voiceProvider: voice,
      downloadVoice: dl.fn,
      now: NOW,
    });

    expect(dl.calls.count).toBe(0);
    expect(transcribeCalls.count).toBe(0);
    expect(h.store(CHAT).transactions.length).toBe(0);
    expect(h.store(CHAT).usage.length).toBe(0);
    expect(tg.sent.length).toBe(0);
  });
});
