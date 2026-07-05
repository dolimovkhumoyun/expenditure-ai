export { adminPrisma } from './client.js';

// Tenancy enforcement layer (Phase 1): guarded default client + scoped repositories. Tenant models
// must be touched through `forChat(chatId)`; `prisma` is guarded so accidental unscoped queries throw.
export {
  prisma,
  forChat,
  getChat,
  ensureUser,
  getQuotaOverride,
  recordLlmUsage,
  createSupportTicket,
  buildChatRepositories,
  assertTenantScope,
  TenantScopeError,
  TENANT_MODELS,
} from './tenancy.js';
export type {
  ChatRepositories,
  TenantClient,
  CategorySeedInput,
  UsageDelta,
  UserIdentity,
  LlmOperation,
  LlmProvider,
  LlmUsageEntry,
} from './tenancy.js';

// Re-export the generated enums and types through the db boundary so the rest of the monorepo
// gets Prisma types (e.g. `Plan`, `ChatStatus`) without importing `@prisma/client` directly,
// which the ESLint no-raw-prisma rule forbids outside packages/db.
export {
  Prisma,
  Plan,
  ChatStatus,
  MemberRole,
  TxType,
  Source,
  TxStatus,
  AdminRole,
} from '@prisma/client';
export type {
  Chat,
  User,
  ChatMember,
  Category,
  Transaction,
  Usage,
  Subscription,
  AdminUser,
  AuditLog,
  QuotaOverride,
  AdminSession,
  LlmUsage,
  SupportTicket,
} from '@prisma/client';
