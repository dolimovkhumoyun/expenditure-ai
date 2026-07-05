import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prisma, forChat, MemberRole } from '@budget/db';
import { DEFAULT_CATEGORIES } from '@budget/shared';
import { onboardChat } from './onboarding.js';

/**
 * onboardChat orchestration (docs/tenancy.md §1) with a mocked db: registers the adder as OWNER,
 * seeds the default categories once, and is idempotent on re-add. No Telegram, no real DB.
 */
vi.mock('@budget/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@budget/db')>();
  return {
    ...actual, // real enums (Plan, ChatStatus, MemberRole)
    prisma: {
      chat: { findUnique: vi.fn(), upsert: vi.fn() },
      user: { upsert: vi.fn() },
    },
    forChat: vi.fn(),
  };
});

const repo = {
  members: { upsert: vi.fn() },
  categories: { listActive: vi.fn(), createMany: vi.fn() },
};

const input = {
  chatId: 1n,
  title: 'T',
  type: 'group',
  adderId: 7n,
  adderFirstName: 'Ann',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(forChat).mockReturnValue(repo as never);
  vi.mocked(prisma.chat.upsert).mockResolvedValue({ id: 1n, language: 'ru' } as never);
  vi.mocked(prisma.user.upsert).mockResolvedValue({} as never);
});

describe('onboardChat', () => {
  it('onboards a fresh chat: registers OWNER and seeds categories once', async () => {
    vi.mocked(prisma.chat.findUnique).mockResolvedValue(null);
    repo.categories.listActive.mockResolvedValue([]);

    const res = await onboardChat(input);

    expect(res.isNew).toBe(true);
    expect(vi.mocked(prisma.chat.upsert)).toHaveBeenCalledOnce();
    expect(repo.members.upsert).toHaveBeenCalledWith(7n, MemberRole.OWNER);
    expect(repo.categories.createMany).toHaveBeenCalledOnce();
    const seeded = vi.mocked(repo.categories.createMany).mock.lastCall?.[0];
    expect(seeded).toHaveLength(DEFAULT_CATEGORIES.length);
  });

  it('is idempotent on re-add: does not reseed categories', async () => {
    vi.mocked(prisma.chat.findUnique).mockResolvedValue({
      id: 1n,
      onboardedAt: new Date(),
    } as never);
    repo.categories.listActive.mockResolvedValue(
      new Array(DEFAULT_CATEGORIES.length).fill({}),
    );

    const res = await onboardChat(input);

    expect(res.isNew).toBe(false);
    expect(repo.categories.createMany).not.toHaveBeenCalled();
    // upsert with a no-op update means the existing owner is never demoted.
    expect(repo.members.upsert).toHaveBeenCalledWith(7n, MemberRole.OWNER);
  });
});
