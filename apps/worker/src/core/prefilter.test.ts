import { describe, it, expect } from 'vitest';
import { prefilter } from './prefilter.js';

describe('prefilter', () => {
  it('skips empty and too-short messages', () => {
    expect(prefilter(undefined)).toEqual({ skip: true, reason: 'empty' });
    expect(prefilter('ok')).toEqual({ skip: true, reason: 'too-short' });
  });

  it('skips chatter with no amount signal', () => {
    expect(prefilter('salom, qalaysan?')).toEqual({ skip: true, reason: 'no-amount-signal' });
  });

  it('keeps messages with a digit or a spelled number', () => {
    expect(prefilter('taxi 25000').skip).toBe(false);
    expect(prefilter('потратил сто тысяч на такси').skip).toBe(false);
  });
});
