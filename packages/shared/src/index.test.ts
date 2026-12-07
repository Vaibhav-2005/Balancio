import { describe, expect, it } from 'vitest';
import { balanceTone, formatMoney, transactionSchema } from './index';

describe('money rules', () => {
  it('makes only positive balances green', () => {
    expect(balanceTone('1')).toBe('positive');
    expect(balanceTone('0')).toBe('nonpositive');
    expect(balanceTone('-1')).toBe('nonpositive');
  });
  it('formats debt and credit in minor units', () => {
    expect(formatMoney('-12345')).toContain('123.45');
    expect(formatMoney('12345')).toContain('123.45');
  });
  it('rejects invalid dates and zero transactions', () => {
    expect(transactionSchema.safeParse({ amountMinor: 0, occurredOn: '2026-02-01', remark: '' }).success).toBe(false);
    expect(transactionSchema.safeParse({ amountMinor: 100, occurredOn: '2026-02-30', remark: '' }).success).toBe(false);
  });
});
