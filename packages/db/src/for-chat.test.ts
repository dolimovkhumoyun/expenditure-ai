import { describe, it, expect, vi } from 'vitest';
import { buildChatRepositories, type TenantClient } from './tenancy.js';
import { MemberRole, TxStatus } from './index.js';

/**
 * forChat() repositories must inject `chatId` into every operation (docs/database.md §3). Tests use
 * a spy client through the `buildChatRepositories` seam — no DB required, always run in CI.
 */
const CHAT = 100n;

function spyClient() {
  const make = () => ({
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
    findMany: vi.fn().mockResolvedValue([]),
    findFirst: vi.fn().mockResolvedValue(null),
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({}),
    update: vi.fn().mockResolvedValue({}),
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    upsert: vi.fn().mockResolvedValue({}),
    groupBy: vi.fn().mockResolvedValue([]),
  });
  const client = {
    category: make(),
    chatMember: make(),
    transaction: make(),
    usage: make(),
    subscription: make(),
  };
  return { client, repos: buildChatRepositories(client as unknown as TenantClient, CHAT) };
}

describe('forChat repositories inject chatId', () => {
  it('categories.createMany maps chatId into every row', async () => {
    const { client, repos } = spyClient();
    await repos.categories.createMany([
      { code: 'food', nameUz: 'a', nameRu: 'b', nameEn: 'c' },
      { code: 'transport', nameUz: 'a', nameRu: 'b', nameEn: 'c' },
    ]);
    expect(client.category.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({ code: 'food', chatId: CHAT }),
          expect.objectContaining({ code: 'transport', chatId: CHAT }),
        ],
      }),
    );
  });

  it('categories.listActive scopes to chatId and non-archived', async () => {
    const { client, repos } = spyClient();
    await repos.categories.listActive();
    expect(client.category.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { chatId: CHAT, isArchived: false } }),
    );
  });

  it('categories.findByCode uses the composite key with chatId', async () => {
    const { client, repos } = spyClient();
    await repos.categories.findByCode('food');
    expect(client.category.findUnique).toHaveBeenCalledWith({
      where: { chatId_code: { chatId: CHAT, code: 'food' } },
    });
  });

  it('categories.archive scopes updateMany to chatId and id', async () => {
    const { client, repos } = spyClient();
    await repos.categories.archive(5);
    expect(client.category.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { chatId: CHAT, id: 5 } }),
    );
  });

  it('members.upsert sets role on create but never demotes on update', async () => {
    const { client, repos } = spyClient();
    await repos.members.upsert(7n, MemberRole.OWNER);
    expect(client.chatMember.upsert).toHaveBeenCalledWith({
      where: { chatId_userId: { chatId: CHAT, userId: 7n } },
      create: { chatId: CHAT, userId: 7n, role: MemberRole.OWNER },
      update: {},
    });
  });

  it('members.ensure creates a MEMBER without touching role on conflict', async () => {
    const { client, repos } = spyClient();
    await repos.members.ensure(9n);
    expect(client.chatMember.upsert).toHaveBeenCalledWith({
      where: { chatId_userId: { chatId: CHAT, userId: 9n } },
      create: { chatId: CHAT, userId: 9n },
      update: {},
    });
  });

  it('transactions.findMany merges chatId into an existing where', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.findMany({ where: { categoryId: 3 } });
    expect(client.transaction.findMany).toHaveBeenCalledWith({
      where: { categoryId: 3, chatId: CHAT },
    });
  });

  it('transactions.findById scopes findFirst to chatId and id (forged-callback guard)', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.findById(42);
    expect(client.transaction.findFirst).toHaveBeenCalledWith({
      where: { chatId: CHAT, id: 42 },
      include: { category: true },
    });
  });

  it('transactions.findLastByUser scopes to chatId + user and excludes deleted', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.findLastByUser(7n);
    expect(client.transaction.findFirst).toHaveBeenCalledWith({
      where: { chatId: CHAT, userId: 7n, status: { not: TxStatus.DELETED } },
      orderBy: { id: 'desc' },
    });
  });

  it('transactions.setStatus scopes updateMany to chatId and id', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.setStatus(9, TxStatus.DELETED);
    expect(client.transaction.updateMany).toHaveBeenCalledWith({
      where: { chatId: CHAT, id: 9 },
      data: { status: TxStatus.DELETED },
    });
  });

  it('transactions.applyCorrection scopes updateMany to chatId and id', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.applyCorrection(9, { amount: '30.00' });
    expect(client.transaction.updateMany).toHaveBeenCalledWith({
      where: { chatId: CHAT, id: 9 },
      data: { amount: '30.00' },
    });
  });

  it('transactions.groupByCategory injects chatId into the groupBy where', async () => {
    const { client, repos } = spyClient();
    const from = new Date('2026-07-01T00:00:00Z');
    const to = new Date('2026-07-31T00:00:00Z');
    await repos.transactions.groupByCategory({ from, to });
    expect(client.transaction.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['categoryId', 'currency'],
        where: expect.objectContaining({ chatId: CHAT, txDate: { gte: from, lte: to } }),
        _sum: { amount: true },
      }),
    );
  });

  it('transactions.create injects chatId into data', async () => {
    const { client, repos } = spyClient();
    await repos.transactions.create({
      amount: '10' as never,
      currency: 'UZS',
      categoryId: 1,
      userId: 1n,
      txDate: new Date(),
      source: 'TEXT',
      confidence: 1,
      rawMessageId: 1n,
    });
    expect(client.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ chatId: CHAT }) }),
    );
  });

  it('usage and subscriptions scope findMany to chatId', async () => {
    const { client, repos } = spyClient();
    await repos.usage.findMany();
    await repos.subscriptions.findMany();
    expect(client.usage.findMany).toHaveBeenCalledWith({ where: { chatId: CHAT } });
    expect(client.subscription.findMany).toHaveBeenCalledWith({ where: { chatId: CHAT } });
  });
});
