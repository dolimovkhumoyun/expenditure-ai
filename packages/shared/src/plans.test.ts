import { describe, it, expect } from 'vitest';
import { PLANS, getPlan, PRO_ABUSE_CEILING } from './plans.js';

describe('plans', () => {
  it('matches the FREE quota table (docs/tenancy.md §2)', () => {
    expect(PLANS.FREE.quota).toEqual({
      transactions: 300,
      voiceMinutes: 30,
      receipts: 30,
      qaRequests: 50,
      retentionMonths: 12,
    });
  });

  it('marks PRO transactions and retention as unlimited', () => {
    expect(PLANS.PRO.quota.transactions).toBeNull();
    expect(PLANS.PRO.quota.retentionMonths).toBeNull();
    expect(PLANS.PRO.quota.voiceMinutes).toBe(300);
  });

  it('exposes a PRO abuse ceiling', () => {
    expect(PRO_ABUSE_CEILING).toBeGreaterThan(0);
  });

  it('getPlan returns the plan by id', () => {
    expect(getPlan('FREE').id).toBe('FREE');
    expect(getPlan('PRO').id).toBe('PRO');
  });
});
