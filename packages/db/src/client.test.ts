import { describe, it, expect } from 'vitest';
import { prisma, Plan, TxStatus } from './index.js';
import { DEFAULT_CATEGORIES } from '@budget/shared/categories';

describe('db package', () => {
  it('instantiates a Prisma client exposing tenant models', () => {
    expect(prisma).toBeDefined();
    expect(prisma.chat).toBeDefined();
    expect(prisma.transaction).toBeDefined();
    expect(prisma.category).toBeDefined();
  });

  it('re-exports generated enums through the db boundary', () => {
    expect(Plan.FREE).toBe('FREE');
    expect(Plan.PRO).toBe('PRO');
    expect(TxStatus.CONFIRMED).toBe('CONFIRMED');
  });

  it('ships the 11 default categories including "other"', () => {
    expect(DEFAULT_CATEGORIES).toHaveLength(11);
    expect(DEFAULT_CATEGORIES.map((c) => c.code)).toContain('other');
  });
});
