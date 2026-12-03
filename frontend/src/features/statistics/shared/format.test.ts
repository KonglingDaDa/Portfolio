import { describe, expect, it } from 'vitest';
import { formatMoney } from '../../../components/layout/formatMoney';
import { fmtMoney, fmtMoneyCompact, fmtR, fmtUnit, fmtPrice, tone } from './format';
import { money, signedMoney, compactMoney, price, pct } from '../../stocks/lib/format';

describe('exact monetary presentation and privacy', () => {
  it.each([
    ['9007199254740993.123456', '$9,007,199,254,740,993.123456'],
    ['-12.5', '−$12.50'], ['0', '$0.00'], ['1234.01', '$1,234.01'],
  ])('formats %s without floating point loss', (input, output) => expect(formatMoney(input, false)).toBe(output));
  it.each([null, undefined])('keeps missing money honest (%s)', (value) => {
    expect(formatMoney(value, false)).toBe('—');
    expect(formatMoney(value, true)).toBe('—');
    expect(fmtMoney(value, true)).toBe('—');
    expect(money(value, false)).toBe('—');
    expect(compactMoney(value, true)).toBe('—');
  });
  it.each(['12.345', '-12.345', '9007199254740993.01'])('masks every money surface (%s)', (value) => {
    for (const fn of [formatMoney, fmtMoney, fmtMoneyCompact, fmtPrice, money, signedMoney, compactMoney, price]) expect(fn(value, true)).toBe('$••••');
  });
  it('rounds exact decimal cents consistently across stocks and intraday', () => {
    expect(fmtMoney('12.345', false)).toBe('+$12.35');
    expect(money('12.345', false)).toBe('$12.35');
    expect(signedMoney('-12.345', false)).toBe('−$12.35');
    expect(fmtMoney('0', false)).toBe('$0.00');
    expect(fmtMoney('12.34', false, false)).toBe('$12.34');
  });
  it('keeps R and percentages visible while dollars are masked', () => {
    expect(fmtUnit('1.95', 'R', true)).toBe('+1.95R');
    expect(fmtUnit('1.95', '$', true)).toBe('$••••');
    expect(fmtUnit('1.95', '$', false)).toBe('+$1.95');
    expect(fmtR('-0.125')).toBe('−0.13R');
    expect(pct('50', 1)).toBe('50.0%');
    expect(fmtR(null)).toBe('—');
  });
  it('rejects malformed money and does not pretend absent values are gains', () => {
    expect(() => formatMoney('NaN', false)).toThrow(TypeError);
    expect(tone(null)).toBe('neutral');
    expect(tone('-0.01')).toBe('negative');
    expect(tone('0.01')).toBe('positive');
  });
});
