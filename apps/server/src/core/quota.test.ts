import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setRateLimitRedis } from '@budget/shared';

/** The Redis shape `setRateLimitRedis` accepts, without a direct ioredis import. */
type FakeRedis = NonNullable<Parameters<typeof setRateLimitRedis>[0]>;

/**
 * Quota + global-budget admission (docs/tenancy.md §2–3, docs/testing.md §1). Verifies the effective
 * limit precedence (override → plan → abuse ceiling), the monthly check against recorded usage, and the
 * budget circuit breaker that pauses non-essential work (voice/receipts/Q&A) while leaving essential
 * text logging admissible. `@budget/db` is mocked; the daily-spend read is driven by a fake Redis.
 */

vi.mock('@budget/db', () => ({
  getQuotaOverride: vi.fn(),
  forChat: vi.fn(),
}));

const { getQuotaOverride, forChat } = await import('@budget/db');
const { resolveLimit, checkQuota, admit } = await import('./quota.js');

type Chatish = { id: bigint; plan: 'FREE' | 'PRO' };
const chat = (plan: 'FREE' | 'PRO'): Chatish => ({ id: -1n, plan });

function mockUsage(counters: Record<string, number> | null): void {
  vi.mocked(forChat).mockReturnValue({
    usage: { findForPeriod: async () => counters },
  } as unknown as ReturnType<typeof forChat>);
}

function setOverride(o: Record<string, number> | null): void {
  vi.mocked(getQuotaOverride).mockResolvedValue(o as never);
}

/** A fake Redis exposing just the `get` the daily-spend reader needs. */
function fakeRedisWithSpend(spend: string | null): FakeRedis {
  return { get: async () => spend } as unknown as FakeRedis;
}

beforeEach(() => {
  vi.clearAllMocks();
  setRateLimitRedis(undefined); // no injected client ⇒ daily spend reads as 0 under NODE_ENV=test.
  setOverride(null);
});

describe('resolveLimit', () => {
  it('uses the plan default when there is no override', () => {
    expect(resolveLimit('FREE', null, 'transactions')).toBe(300);
    expect(resolveLimit('FREE', null, 'qaRequests')).toBe(50);
  });

  it('caps "unlimited" PRO transactions at the abuse ceiling', () => {
    expect(resolveLimit('PRO', null, 'transactions')).toBe(5000);
  });

  it('lets an admin override beat the plan default', () => {
    expect(resolveLimit('FREE', { qaRequests: 999 } as never, 'qaRequests')).toBe(999);
  });
});

describe('checkQuota', () => {
  it('admits while under the monthly limit and blocks at it', async () => {
    mockUsage({ transactions: 299 });
    expect(await checkQuota(chat('FREE') as never, 'transactions')).toBe(true);

    mockUsage({ transactions: 300 });
    expect(await checkQuota(chat('FREE') as never, 'transactions')).toBe(false);
  });

  it('treats an absent usage row as zero used', async () => {
    mockUsage(null);
    expect(await checkQuota(chat('FREE') as never, 'receipts')).toBe(true);
  });

  it('honours a quota override over the plan default', async () => {
    setOverride({ receipts: 1 });
    mockUsage({ receipts: 1 });
    expect(await checkQuota(chat('FREE') as never, 'receipts')).toBe(false);
  });
});

describe('admit', () => {
  it('allows essential text logging even when the daily budget is exhausted', async () => {
    setRateLimitRedis(fakeRedisWithSpend('999'));
    mockUsage({ transactions: 0 });
    expect(await admit(chat('FREE') as never, 'transactions')).toEqual({ allowed: true });
  });

  it('pauses non-essential work when the daily budget is exhausted', async () => {
    setRateLimitRedis(fakeRedisWithSpend('999'));
    mockUsage({ receipts: 0 });
    expect(await admit(chat('FREE') as never, 'receipts')).toEqual({
      allowed: false,
      reason: 'budget',
    });
  });

  it('reports a quota block when within budget but over the monthly limit', async () => {
    mockUsage({ qaRequests: 50 });
    expect(await admit(chat('FREE') as never, 'qaRequests')).toEqual({
      allowed: false,
      reason: 'quota',
    });
  });
});
