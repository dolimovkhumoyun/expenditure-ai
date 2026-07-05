import { describe, it, expect } from 'vitest';
import { assertTenantScope, TenantScopeError, TENANT_MODELS } from './tenancy.js';

/**
 * Guard tests (docs/testing.md §3): the tenancy extension must throw when a tenant-scoped model is
 * queried without `chatId`. These drive the pure validator directly — no DB required, always run in
 * CI. The two-tenant leak test lives in isolation.integration.test.ts (DB-backed, gated).
 */
const CHAT = 42n;

describe('assertTenantScope — throws when chatId is missing', () => {
  it('create without chatId in data', () => {
    expect(() => assertTenantScope('Transaction', 'create', { data: { amount: 10 } })).toThrow(
      TenantScopeError,
    );
  });

  it('createMany when any row lacks chatId', () => {
    expect(() =>
      assertTenantScope('Category', 'createMany', {
        data: [{ code: 'food', chatId: CHAT }, { code: 'transport' }],
      }),
    ).toThrow(TenantScopeError);
  });

  it('findMany without a where clause', () => {
    expect(() => assertTenantScope('Transaction', 'findMany', {})).toThrow(TenantScopeError);
  });

  it('findMany with a where clause missing chatId', () => {
    expect(() =>
      assertTenantScope('Transaction', 'findMany', { where: { categoryId: 3 } }),
    ).toThrow(TenantScopeError);
  });

  it('findUnique with a composite key missing chatId', () => {
    expect(() =>
      assertTenantScope('ChatMember', 'findUnique', { where: { userId: 7n } }),
    ).toThrow(TenantScopeError);
  });

  it('count without chatId (would count across tenants)', () => {
    expect(() => assertTenantScope('Usage', 'count', {})).toThrow(TenantScopeError);
  });

  it('upsert missing chatId in create', () => {
    expect(() =>
      assertTenantScope('Subscription', 'upsert', {
        where: { chatId: CHAT },
        create: { plan: 'PRO' },
        update: {},
      }),
    ).toThrow(TenantScopeError);
  });

  it('delete without chatId', () => {
    expect(() => assertTenantScope('Category', 'delete', { where: { id: 1 } })).toThrow(
      TenantScopeError,
    );
  });
});

describe('assertTenantScope — passes when chatId is present', () => {
  it('create with chatId in data', () => {
    expect(() =>
      assertTenantScope('Transaction', 'create', { data: { chatId: CHAT, amount: 10 } }),
    ).not.toThrow();
  });

  it('createMany with chatId in every row', () => {
    expect(() =>
      assertTenantScope('Category', 'createMany', {
        data: [{ code: 'food', chatId: CHAT }, { code: 'transport', chatId: CHAT }],
      }),
    ).not.toThrow();
  });

  it('createMany with an empty array (creates nothing, cannot leak)', () => {
    expect(() => assertTenantScope('Category', 'createMany', { data: [] })).not.toThrow();
  });

  it('findMany with chatId in where', () => {
    expect(() =>
      assertTenantScope('Transaction', 'findMany', { where: { chatId: CHAT } }),
    ).not.toThrow();
  });

  it('findUnique with a composite key carrying chatId', () => {
    expect(() =>
      assertTenantScope('ChatMember', 'findUnique', {
        where: { chatId_userId: { chatId: CHAT, userId: 7n } },
      }),
    ).not.toThrow();
  });

  it('upsert with chatId in both where and create', () => {
    expect(() =>
      assertTenantScope('Subscription', 'upsert', {
        where: { chatId: CHAT },
        create: { chatId: CHAT, plan: 'PRO' },
        update: {},
      }),
    ).not.toThrow();
  });
});

describe('assertTenantScope — ignores non-tenant models', () => {
  it('Chat queries are unrestricted (Chat is the tenant root)', () => {
    expect(() => assertTenantScope('Chat', 'findMany', {})).not.toThrow();
    expect(() => assertTenantScope('Chat', 'findUnique', { where: { id: CHAT } })).not.toThrow();
  });

  it('User queries are unrestricted (users are global)', () => {
    expect(() => assertTenantScope('User', 'findMany', {})).not.toThrow();
  });

  it('AdminUser / AuditLog are unrestricted', () => {
    expect(() => assertTenantScope('AdminUser', 'findMany', {})).not.toThrow();
    expect(() => assertTenantScope('AuditLog', 'create', { data: {} })).not.toThrow();
  });

  it('undefined model is a no-op', () => {
    expect(() => assertTenantScope(undefined, 'findMany', {})).not.toThrow();
  });
});

describe('TENANT_MODELS', () => {
  it('covers exactly the tenant-scoped models from docs/database.md', () => {
    expect([...TENANT_MODELS].sort()).toEqual(
      ['Category', 'ChatMember', 'Subscription', 'Transaction', 'Usage'].sort(),
    );
  });
});
