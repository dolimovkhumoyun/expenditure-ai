/**
 * Tenancy guard + scoped repositories — Phase 1 (docs/database.md §3, docs/tenancy.md).
 *
 * Cross-tenant data leaks are the #1 risk. This module provides two layers:
 *
 *   1. `tenantGuard` — a Prisma client extension that intercepts every query against a
 *      tenant-scoped model (Transaction, Category, Usage, Subscription, ChatMember) and throws
 *      when `chatId` is missing. It backs the default `prisma` export, so an accidental
 *      `prisma.transaction.findMany()` without a tenant filter fails loudly instead of leaking.
 *      Fail-closed in every environment: the only legitimate ways to touch tenant models are
 *      `forChat()` (always injects chatId) and `adminPrisma` (raw, admin-only) — so the guard
 *      never fires except on a genuine bug.
 *
 *   2. `forChat(chatId)` — the ergonomic, correct-by-construction API worker/onboarding code uses.
 *      Every method injects `chatId`, so it never trips the guard; the guard is defense-in-depth.
 */
import { Prisma, TxStatus, TxType, type MemberRole } from '@prisma/client';
import { baseClient } from './client.js';

/** Models whose rows belong to exactly one tenant (chat). Every query must carry `chatId`. */
export const TENANT_MODELS = new Set([
  'Transaction',
  'Category',
  'Usage',
  'Subscription',
  'ChatMember',
]);

/** Bulk / read operations that scope through a `where` clause. */
const WHERE_SCOPED_OPS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'update',
  'delete',
  'updateMany',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);

/** Thrown when a tenant-model query omits `chatId`. Fail-closed — never swallowed. */
export class TenantScopeError extends Error {
  constructor(message: string) {
    super(`Tenant scope violation: ${message}`);
    this.name = 'TenantScopeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * True if `chatId` is present at the top level, or one level down inside a composite-key object
 * (Prisma shapes like `where: { chatId_userId: { chatId, userId } }`).
 */
function hasChatId(obj: unknown): boolean {
  if (!isRecord(obj)) return false;
  if (obj.chatId != null) return true;
  for (const value of Object.values(obj)) {
    if (isRecord(value) && value.chatId != null) return true;
  }
  return false;
}

/**
 * Pure, DB-free validator — the unit-testable core of the guard. Throws {@link TenantScopeError}
 * when a tenant-scoped model is queried without `chatId`. No-op for non-tenant models.
 */
export function assertTenantScope(
  model: string | undefined,
  operation: string,
  args: unknown,
): void {
  if (!model || !TENANT_MODELS.has(model)) return;

  const a = isRecord(args) ? args : {};
  const fail = (detail: string): never => {
    throw new TenantScopeError(`${model}.${operation} ${detail}`);
  };

  if (operation === 'create') {
    if (!hasChatId(a.data)) fail('requires chatId in data');
    return;
  }

  if (operation === 'createMany' || operation === 'createManyAndReturn') {
    const data = a.data;
    const rows = Array.isArray(data) ? data : [data];
    // An empty array creates nothing, so it cannot leak; otherwise every row must be scoped.
    if (!rows.every((row) => hasChatId(row))) fail('requires chatId in every row');
    return;
  }

  if (operation === 'upsert') {
    if (!hasChatId(a.where)) fail('requires chatId in where');
    if (!hasChatId(a.create)) fail('requires chatId in create');
    return;
  }

  if (WHERE_SCOPED_OPS.has(operation)) {
    if (!hasChatId(a.where)) fail('requires chatId in where');
    return;
  }

  // Unknown operation on a tenant model — fail closed and demand explicit scoping.
  if (!hasChatId(a.where)) fail('requires chatId in where');
}

/**
 * Prisma client extension enforcing {@link assertTenantScope} on every model operation.
 * Applied to the default `prisma` client below.
 */
export const tenantGuard = Prisma.defineExtension({
  name: 'tenant-guard',
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        assertTenantScope(model, operation, args);
        return query(args);
      },
    },
  },
});

/** The guarded default client. All non-admin code imports this (re-exported from `index.ts`). */
export const prisma = baseClient.$extends(tenantGuard);

/** Subset of the guarded client the scoped repositories touch — also the test seam type. */
export type TenantClient = Pick<
  typeof prisma,
  'category' | 'chatMember' | 'transaction' | 'usage' | 'subscription'
>;

/** Category fields (chatId injected by the repository). Mirrors the shared category template. */
export interface CategorySeedInput {
  code: string;
  nameUz: string;
  nameRu: string;
  nameEn: string;
  isArchived?: boolean;
}

/** Counter deltas folded into a chat's monthly `Usage` row (docs/llm-pipeline.md §8). */
export interface UsageDelta {
  transactions?: number;
  voiceMinutes?: number;
  receipts?: number;
  qaRequests?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/**
 * Builds the tenant-scoped repositories against a given client. Production passes the guarded
 * `prisma`; tests pass a spy client to assert `chatId` injection without a database.
 */
export function buildChatRepositories(client: TenantClient, chatId: bigint) {
  return {
    chatId,

    categories: {
      createMany: (items: CategorySeedInput[]) =>
        client.category.createMany({
          data: items.map((c) => ({ ...c, chatId })),
          skipDuplicates: true,
        }),
      listActive: () =>
        client.category.findMany({
          where: { chatId, isArchived: false },
          orderBy: { id: 'asc' },
        }),
      findByCode: (code: string) =>
        client.category.findUnique({ where: { chatId_code: { chatId, code } } }),
      create: (item: CategorySeedInput) => client.category.create({ data: { ...item, chatId } }),
      archive: (id: number) =>
        client.category.updateMany({ where: { chatId, id }, data: { isArchived: true } }),
    },

    members: {
      /** Register a member with a role. Update is a no-op so re-onboarding never demotes an owner. */
      upsert: (userId: bigint, role: MemberRole) =>
        client.chatMember.upsert({
          where: { chatId_userId: { chatId, userId } },
          create: { chatId, userId, role },
          update: {},
        }),
      /** Lazily create a member (defaults to MEMBER) on first activity; never changes an existing role. */
      ensure: (userId: bigint) =>
        client.chatMember.upsert({
          where: { chatId_userId: { chatId, userId } },
          create: { chatId, userId },
          update: {},
        }),
      get: (userId: bigint) =>
        client.chatMember.findUnique({ where: { chatId_userId: { chatId, userId } } }),
    },

    transactions: {
      findMany: (args?: Prisma.TransactionFindManyArgs) =>
        client.transaction.findMany({ ...args, where: { ...args?.where, chatId } }),
      create: (data: Omit<Prisma.TransactionUncheckedCreateInput, 'chatId'>) =>
        client.transaction.create({ data: { ...data, chatId } }),
      /** Load one row (with its category) scoped to this chat — a foreign id resolves to null. */
      findById: (id: number) =>
        client.transaction.findFirst({ where: { chatId, id }, include: { category: true } }),
      /** The chat's most recent confirmed transactions (with category) — backs Q&A `getRecentTransactions`. */
      listRecent: (limit: number) =>
        client.transaction.findMany({
          where: { chatId, status: TxStatus.CONFIRMED },
          orderBy: { txDate: 'desc' },
          take: limit,
          include: { category: true },
        }),
      /** The caller's most recent non-deleted transaction — backs `/undo`. */
      findLastByUser: (userId: bigint) =>
        client.transaction.findFirst({
          where: { chatId, userId, status: { not: TxStatus.DELETED } },
          orderBy: { id: 'desc' },
        }),
      /** Transition status, scoped. `count === 0` means the id isn't in this chat (forged / gone). */
      setStatus: (id: number, status: TxStatus) =>
        client.transaction.updateMany({ where: { chatId, id }, data: { status } }),
      /** Apply corrected fields to an existing row, scoped. `count === 0` ⇒ not this chat's row. */
      applyCorrection: (id: number, data: Prisma.TransactionUncheckedUpdateManyInput) =>
        client.transaction.updateMany({ where: { chatId, id }, data }),
      /** Sum confirmed expenses per (category, currency) over a date window — backs `/month`,`/week`. */
      groupByCategory: (range: { from: Date; to: Date }) =>
        client.transaction.groupBy({
          by: ['categoryId', 'currency'],
          where: {
            chatId,
            status: TxStatus.CONFIRMED,
            type: TxType.EXPENSE,
            txDate: { gte: range.from, lte: range.to },
          },
          _sum: { amount: true },
        }),
      /** Sum confirmed expenses per (payer, currency) over a date window — backs Q&A "by user" (§6). */
      groupByUser: (range: { from: Date; to: Date }) =>
        client.transaction.groupBy({
          by: ['userId', 'currency'],
          where: {
            chatId,
            status: TxStatus.CONFIRMED,
            type: TxType.EXPENSE,
            txDate: { gte: range.from, lte: range.to },
          },
          _sum: { amount: true },
        }),
      /**
       * Sum confirmed expenses over [from, to] per currency, optionally filtered by category id,
       * payer, or currency — backs the Q&A `getTotal` tool (§6). All filters are ANDed with `chatId`.
       */
      totalByCurrency: (
        range: { from: Date; to: Date },
        filters: { categoryId?: number; userId?: bigint; currency?: string } = {},
      ) =>
        client.transaction.groupBy({
          by: ['currency'],
          where: {
            chatId,
            status: TxStatus.CONFIRMED,
            type: TxType.EXPENSE,
            txDate: { gte: range.from, lte: range.to },
            ...(filters.categoryId != null ? { categoryId: filters.categoryId } : {}),
            ...(filters.userId != null ? { userId: filters.userId } : {}),
            ...(filters.currency != null ? { currency: filters.currency } : {}),
          },
          _sum: { amount: true },
        }),
    },

    usage: {
      findMany: (args?: Prisma.UsageFindManyArgs) =>
        client.usage.findMany({ ...args, where: { ...args?.where, chatId } }),
      /** The current month's counters row (or null before any usage) — backs the quota gate (Phase 6). */
      findForPeriod: (period: string) =>
        client.usage.findUnique({ where: { chatId_period: { chatId, period } } }),
      create: (data: Omit<Prisma.UsageUncheckedCreateInput, 'chatId'>) =>
        client.usage.create({ data: { ...data, chatId } }),
      /**
       * Increment the current period's counters, creating the row on first use. Idempotent per call,
       * atomic per counter — the single write path for LLM/transaction accounting.
       */
      record: (period: string, delta: UsageDelta) =>
        client.usage.upsert({
          where: { chatId_period: { chatId, period } },
          create: {
            chatId,
            period,
            transactions: delta.transactions ?? 0,
            voiceMinutes: delta.voiceMinutes ?? 0,
            receipts: delta.receipts ?? 0,
            qaRequests: delta.qaRequests ?? 0,
            inputTokens: delta.inputTokens ?? 0,
            outputTokens: delta.outputTokens ?? 0,
            costUsd: delta.costUsd ?? 0,
          },
          update: {
            transactions: { increment: delta.transactions ?? 0 },
            voiceMinutes: { increment: delta.voiceMinutes ?? 0 },
            receipts: { increment: delta.receipts ?? 0 },
            qaRequests: { increment: delta.qaRequests ?? 0 },
            inputTokens: { increment: delta.inputTokens ?? 0 },
            outputTokens: { increment: delta.outputTokens ?? 0 },
            costUsd: { increment: delta.costUsd ?? 0 },
          },
        }),
    },

    subscriptions: {
      findMany: (args?: Prisma.SubscriptionFindManyArgs) =>
        client.subscription.findMany({ ...args, where: { ...args?.where, chatId } }),
      create: (data: Omit<Prisma.SubscriptionUncheckedCreateInput, 'chatId'>) =>
        client.subscription.create({ data: { ...data, chatId } }),
    },
  };
}

/** A tenant-scoped repository bundle. Worker/onboarding code uses only this to touch tenant models. */
export type ChatRepositories = ReturnType<typeof buildChatRepositories>;

/** Obtain the scoped repositories for a chat. The only sanctioned way to read/write tenant models. */
export function forChat(chatId: bigint): ChatRepositories {
  return buildChatRepositories(prisma, chatId);
}

/**
 * Load a chat's settings row (language, currency, timezone, status). `Chat` is the tenant *root*,
 * not a tenant-scoped model, so this is a plain guarded read — but it lives here so all Prisma access
 * stays inside packages/db (Hard Rule #1). Returns null for an unknown chat.
 */
export function getChat(chatId: bigint) {
  return prisma.chat.findUnique({ where: { id: chatId } });
}

/** Identity fields for a Telegram user, upserted on first activity. `firstName` is always present. */
export interface UserIdentity {
  id: bigint;
  firstName: string;
  username?: string | null;
  languageCode?: string | null;
}

/**
 * Upsert the global `User` row for a Telegram user (docs/database.md §User). `User` is keyed by the
 * Telegram id and is *not* tenant-scoped (one row per person, shared across every chat they're in), so
 * a plain guarded write is correct — it lives here to keep Prisma access inside packages/db (Hard Rule
 * #1). Needed before writing any row that references the user (Transaction/ChatMember FKs): in a group
 * any member can send the first message, and only the bot-adder is registered at onboarding. Idempotent;
 * refreshes the profile (name/username) on repeat activity but never overwrites it with a blank.
 */
export function ensureUser(user: UserIdentity) {
  return prisma.user.upsert({
    where: { id: user.id },
    create: {
      id: user.id,
      firstName: user.firstName,
      username: user.username ?? null,
      languageCode: user.languageCode ?? null,
    },
    update: { firstName: user.firstName, username: user.username ?? null },
  });
}

/**
 * Load a chat's admin-set quota overrides (docs/tenancy.md §2). `QuotaOverride` is keyed by chatId but
 * is not a tenant-*scoped* model (one row per chat, no cross-tenant fan-out), so a plain guarded read
 * is correct — it lives here to keep all Prisma access inside packages/db (Hard Rule #1). Null ⇒ the
 * chat uses its plan defaults. Written from the admin panel in Phase 7; read by the quota gate now.
 */
export function getQuotaOverride(chatId: bigint) {
  return prisma.quotaOverride.findUnique({ where: { chatId } });
}

/** The distinct LLM operations we bill and chart separately (docs/admin-panel.md §3.1, §3.5). */
export type LlmOperation = 'classify' | 'extract' | 'vision' | 'transcribe' | 'qa';
/** The providers behind those operations. */
export type LlmProvider = 'deepseek' | 'gemini' | 'whisper';

export interface LlmUsageEntry {
  operation: LlmOperation;
  provider: LlmProvider;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/**
 * Append one per-operation LLM cost row (dashboard spend-by-provider + usage breakdown). `LlmUsage`
 * is keyed by an explicit chatId but is not a tenant-*scoped* fan-out model, so a plain guarded write
 * is correct — it lives here to keep all Prisma access inside packages/db (Hard Rule #1). Best-effort:
 * telemetry must never break the pipeline, so failures are swallowed by the caller.
 */
export function recordLlmUsage(chatId: bigint, entry: LlmUsageEntry) {
  return prisma.llmUsage.create({
    data: {
      chatId,
      period: new Date().toISOString().slice(0, 7),
      operation: entry.operation,
      provider: entry.provider,
      inputTokens: entry.inputTokens ?? 0,
      outputTokens: entry.outputTokens ?? 0,
      costUsd: entry.costUsd ?? 0,
    },
  });
}

/**
 * Open a support ticket from `/support <message>` (docs/admin-panel.md §5). `SupportTicket` is not a
 * tenant-scoped model; a plain guarded write keeps Prisma access inside packages/db (Hard Rule #1).
 */
export function createSupportTicket(chatId: bigint, userId: bigint, text: string) {
  return prisma.supportTicket.create({ data: { chatId, userId, text } });
}
