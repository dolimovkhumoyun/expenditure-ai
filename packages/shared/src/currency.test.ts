import { describe, it, expect } from 'vitest';
import { parseAmount, hasAmountSignal, detectCurrency } from './currency.js';

describe('parseAmount', () => {
  const cases: Array<[string, number, string | null]> = [
    ["kecha go'shtga 120 ming ketdi", 120000, null],
    ['заплатил за свет 250к', 250000, null],
    ['50к', 50000, null],
    ['85k', 85000, null],
    ['1.5 млн ремонт', 1500000, null],
    ['потратил сто тысяч на такси', 100000, null],
    ['кофе 25000', 25000, null],
    ['paid $20 for books', 20, 'USD'],
    ['зарплата 4 млн пришла', 4000000, null],
    ['обед 45 ming', 45000, null],
  ];

  it.each(cases)('%s → %i', (text, amount, currency) => {
    const parsed = parseAmount(text);
    expect(parsed?.amount).toBe(amount);
    expect(parsed?.currency ?? null).toBe(currency);
  });

  it('returns null when there is no amount', () => {
    expect(parseAmount('salom qalaysan')).toBeNull();
  });
});

describe('hasAmountSignal', () => {
  it('keeps spelled numbers (no false-negative on "сто тысяч")', () => {
    expect(hasAmountSignal('потратил сто тысяч на такси')).toBe(true);
    expect(hasAmountSignal('yuz ming')).toBe(true);
  });

  it('keeps any digit', () => {
    expect(hasAmountSignal('taxi 25000')).toBe(true);
  });

  it('drops plain chatter with no amount', () => {
    expect(hasAmountSignal('salom, qalaysan?')).toBe(false);
    expect(hasAmountSignal('good morning')).toBe(false);
  });
});

describe('detectCurrency', () => {
  it('detects markers, else null', () => {
    expect(detectCurrency('$20')).toBe('USD');
    expect(detectCurrency('€50')).toBe('EUR');
    expect(detectCurrency('20 euro')).toBe('EUR');
    expect(detectCurrency('50 zł')).toBe('PLN');
    expect(detectCurrency('30 PLN')).toBe('PLN');
    expect(detectCurrency('120 ming')).toBeNull();
  });
});
