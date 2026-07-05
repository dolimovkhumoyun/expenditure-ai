/**
 * Shared zod schemas + DTO types for the admin API (docs/admin-panel.md §4). The server validates every
 * request against these; the SPA imports the inferred types for its typed client. Kept provider- and
 * Prisma-free so both sides can depend on it. Cursor pagination everywhere (`limit` ≤ 100).
 */
import { z } from 'zod';

// ── Common ─────────────────────────────────────────────────────────────────

export const MAX_PAGE_LIMIT = 100;

/** Cursor-pagination query params shared by every list endpoint. */
export const paginationSchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(50),
});
export type Pagination = z.infer<typeof paginationSchema>;

/** A page of rows plus the cursor to fetch the next one (null ⇒ last page). */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const CHAT_STATUSES = ['ACTIVE', 'SUSPENDED', 'LEFT'] as const;
export const PLAN_NAMES = ['FREE', 'PRO'] as const;
export const TX_STATUSES = ['PENDING', 'CONFIRMED', 'DELETED'] as const;
export const TX_SOURCES = ['TEXT', 'VOICE', 'RECEIPT'] as const;
export const ADMIN_ROLES = ['SUPERADMIN', 'SUPPORT'] as const;
export type AdminRoleName = (typeof ADMIN_ROLES)[number];

// ── Auth ───────────────────────────────────────────────────────────────────

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totp: z.string().regex(/^\d{6}$/, 'TOTP must be 6 digits'),
});
export type LoginRequest = z.infer<typeof loginSchema>;

export interface AdminMe {
  id: number;
  email: string;
  role: AdminRoleName;
}

export interface LoginResponse {
  accessToken: string;
  expiresIn: number; // seconds
  admin: AdminMe;
}

// ── Dashboard ────────────────────────────────────────────────────────────────

export interface DashboardKpis {
  chats: { active: number; suspended: number; total: number };
  newChats: { last7d: number; last30d: number };
  transactionsToday: number;
  dauChats: number;
  spend: { todayUsd: number; monthUsd: number; dailyBudgetUsd: number };
  queue: { depth: number; deadLetter: number };
}

export interface ProviderSpendPoint {
  date: string; // "2026-07-05"
  deepseek: number;
  gemini: number;
  whisper: number;
}

// ── Chats ──────────────────────────────────────────────────────────────────

export const chatListQuerySchema = paginationSchema.extend({
  status: z.enum(CHAT_STATUSES).optional(),
  plan: z.enum(PLAN_NAMES).optional(),
  search: z.string().trim().optional(),
  sort: z.enum(['createdAt', 'cost', 'activity']).default('createdAt'),
});
export type ChatListQuery = z.infer<typeof chatListQuerySchema>;

export interface ChatListItem {
  id: string; // BigInt serialized
  title: string;
  plan: string;
  status: string;
  members: number;
  txThisMonth: number;
  costThisMonthUsd: number;
  createdAt: string;
}

export interface ChatDetail {
  id: string;
  title: string;
  type: string;
  plan: string;
  status: string;
  suspendReason: string | null;
  language: string;
  defaultCurrency: string;
  timezone: string;
  onboardedAt: string | null;
  createdAt: string;
  members: { userId: string; firstName: string; username: string | null; role: string }[];
  quota: { key: string; used: number; limit: number | null }[];
  quotaOverride: {
    transactions: number | null;
    voiceMinutes: number | null;
    receipts: number | null;
    qaRequests: number | null;
    reason: string;
  } | null;
  usageHistory: { period: string; transactions: number; costUsd: number }[];
  subscriptions: {
    id: number;
    plan: string;
    starsAmount: number;
    startsAt: string;
    expiresAt: string;
  }[];
}

export const suspendSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type SuspendRequest = z.infer<typeof suspendSchema>;

export const quotaOverrideSchema = z.object({
  transactions: z.number().int().nonnegative().nullable().optional(),
  voiceMinutes: z.number().nonnegative().nullable().optional(),
  receipts: z.number().int().nonnegative().nullable().optional(),
  qaRequests: z.number().int().nonnegative().nullable().optional(),
  reason: z.string().trim().min(1).max(500),
});
export type QuotaOverrideRequest = z.infer<typeof quotaOverrideSchema>;

export const planChangeSchema = z.object({
  plan: z.enum(PLAN_NAMES),
  reason: z.string().trim().min(1).max(500),
});
export type PlanChangeRequest = z.infer<typeof planChangeSchema>;

export const serviceMessageSchema = z.object({ text: z.string().trim().min(1).max(4000) });
export type ServiceMessageRequest = z.infer<typeof serviceMessageSchema>;

// ── Users ──────────────────────────────────────────────────────────────────

export const userListQuerySchema = paginationSchema.extend({
  search: z.string().trim().optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

export interface UserListItem {
  id: string;
  firstName: string;
  username: string | null;
  isBanned: boolean;
  chatsCount: number;
  txCount: number;
  createdAt: string;
}

export interface UserDetail extends UserListItem {
  memberships: { chatId: string; chatTitle: string; role: string }[];
}

export const banSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type BanRequest = z.infer<typeof banSchema>;

// ── Transactions (read-only cross-tenant browser) ────────────────────────────

export const txListQuerySchema = paginationSchema.extend({
  chatId: z.string().optional(),
  userId: z.string().optional(),
  from: z.string().optional(), // ISO date
  to: z.string().optional(),
  categoryId: z.coerce.number().int().optional(),
  status: z.enum(TX_STATUSES).optional(),
  source: z.enum(TX_SOURCES).optional(),
  minAmount: z.coerce.number().optional(),
  maxAmount: z.coerce.number().optional(),
});
export type TxListQuery = z.infer<typeof txListQuerySchema>;

export interface TxListItem {
  id: number;
  chatId: string;
  chatTitle: string;
  amount: string;
  currency: string;
  type: string;
  categoryCode: string;
  userId: string;
  payerName: string;
  merchant: string | null;
  txDate: string;
  source: string;
  status: string;
  confidence: number;
  rawText: string | null;
}

// ── Usage & DLQ ──────────────────────────────────────────────────────────────

export const usageQuerySchema = paginationSchema.extend({
  period: z.string().optional(), // "2026-07"
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

export interface UsageRow {
  chatId: string;
  chatTitle: string;
  period: string;
  transactions: number;
  voiceMinutes: number;
  receipts: number;
  qaRequests: number;
  costUsd: number;
}

export interface OperationBreakdownRow {
  operation: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface DlqJob {
  id: string;
  name: string;
  attemptsMade: number;
  failedReason: string | null;
  timestamp: number;
  data: unknown;
}

// ── Audit log ────────────────────────────────────────────────────────────────

export const auditQuerySchema = paginationSchema.extend({
  action: z.string().optional(),
  targetType: z.string().optional(),
  targetId: z.string().optional(),
  adminUserId: z.coerce.number().int().optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export interface AuditRow {
  id: number;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  payload: unknown;
  createdAt: string;
}

// ── Support tickets ──────────────────────────────────────────────────────────

export const supportListQuerySchema = paginationSchema.extend({
  status: z.enum(['OPEN', 'REPLIED', 'CLOSED']).optional(),
});
export type SupportListQuery = z.infer<typeof supportListQuerySchema>;

export interface SupportTicketRow {
  id: number;
  chatId: string;
  chatTitle: string;
  userId: string;
  text: string;
  status: string;
  reply: string | null;
  createdAt: string;
}

export const supportReplySchema = z.object({ text: z.string().trim().min(1).max(4000) });
export type SupportReplyRequest = z.infer<typeof supportReplySchema>;
