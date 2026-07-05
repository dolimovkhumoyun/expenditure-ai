import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminPrisma, forChat, MemberRole, TxStatus } from './index.js';

/**
 * Two-tenant isolation (docs/testing.md §3) — DB-backed. Seeds chats A and B, then asserts a
 * chat-A context never sees chat-B rows and a forged B id resolves to nothing. Auto-skips when no
 * Postgres is reachable (or the schema isn't migrated) so CI stays green without extra infra; run
 * it locally with `pnpm dev` Postgres up + migrated.
 */
const A = -9000000000001n;
const B = -9000000000002n;
const UA = 9000000001n;
const UB = 9000000002n;

async function reachable(): Promise<boolean> {
  try {
    await adminPrisma.chat.count();
    return true;
  } catch {
    return false;
  }
}

async function cleanup(): Promise<void> {
  await adminPrisma.transaction.deleteMany({ where: { chatId: { in: [A, B] } } });
  await adminPrisma.category.deleteMany({ where: { chatId: { in: [A, B] } } });
  await adminPrisma.chatMember.deleteMany({ where: { chatId: { in: [A, B] } } });
  await adminPrisma.chat.deleteMany({ where: { id: { in: [A, B] } } });
  await adminPrisma.user.deleteMany({ where: { id: { in: [UA, UB] } } });
}

const dbReachable = await reachable();

describe.skipIf(!dbReachable)('two-tenant isolation (DB-backed)', () => {
  let bCatId = -1;
  let bTxId = -1;

  beforeAll(async () => {
    await cleanup();
    for (const [chatId, userId] of [
      [A, UA],
      [B, UB],
    ] as const) {
      await adminPrisma.chat.create({
        data: { id: chatId, title: 'iso', type: 'supergroup', onboardedAt: new Date() },
      });
      await adminPrisma.user.create({ data: { id: userId, firstName: 'iso' } });
      await forChat(chatId).members.upsert(userId, MemberRole.OWNER);
    }

    const catA = await forChat(A).categories.create({
      code: 'food',
      nameUz: 'a',
      nameRu: 'b',
      nameEn: 'c',
    });
    const catB = await forChat(B).categories.create({
      code: 'food',
      nameUz: 'a',
      nameRu: 'b',
      nameEn: 'c',
    });
    bCatId = catB.id;

    await forChat(A).transactions.create({
      amount: '10.00',
      currency: 'UZS',
      categoryId: catA.id,
      userId: UA,
      txDate: new Date(),
      source: 'TEXT',
      confidence: 1,
      rawMessageId: 1n,
    });
    const txB = await forChat(B).transactions.create({
      amount: '20.00',
      currency: 'UZS',
      categoryId: catB.id,
      userId: UB,
      txDate: new Date(),
      source: 'TEXT',
      confidence: 1,
      rawMessageId: 1n,
    });
    bTxId = txB.id;
  });

  afterAll(cleanup);

  it('categories.listActive returns only the caller tenant rows', async () => {
    const aCats = await forChat(A).categories.listActive();
    expect(aCats.length).toBeGreaterThan(0);
    expect(aCats.every((c) => c.chatId === A)).toBe(true);
    expect(aCats.some((c) => c.id === bCatId)).toBe(false);
  });

  it('transactions.findMany returns only the caller tenant rows', async () => {
    const aTx = await forChat(A).transactions.findMany();
    expect(aTx.length).toBeGreaterThan(0);
    expect(aTx.every((t) => t.chatId === A)).toBe(true);
    expect(aTx.some((t) => t.id === bTxId)).toBe(false);
  });

  it('a forged B transaction id from chat A context resolves to nothing', async () => {
    const forged = await forChat(A).transactions.findMany({ where: { id: bTxId } });
    expect(forged).toHaveLength(0);
  });

  it('findById with a forged B id from chat A returns null', async () => {
    expect(await forChat(A).transactions.findById(bTxId)).toBeNull();
    expect(await forChat(B).transactions.findById(bTxId)).not.toBeNull();
  });

  it('a forged Delete (setStatus on B id from chat A) updates nothing and leaves B intact', async () => {
    const res = await forChat(A).transactions.setStatus(bTxId, TxStatus.DELETED);
    expect(res.count).toBe(0);
    const bRow = await forChat(B).transactions.findById(bTxId);
    expect(bRow?.status).toBe(TxStatus.CONFIRMED);
  });

  it('findLastByUser only ever returns the caller tenant rows', async () => {
    const lastA = await forChat(A).transactions.findLastByUser(UA);
    expect(lastA?.chatId).toBe(A);
    // Chat A has no transaction owned by user B.
    expect(await forChat(A).transactions.findLastByUser(UB)).toBeNull();
  });
});
