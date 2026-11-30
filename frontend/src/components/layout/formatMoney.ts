import type { Decimal } from '../../contracts/types';

// Never coerce a monetary value to a JS number, including for presentation.
// The actual value must not appear in the rendered DOM while Zen mode is active.
export function formatMoney(value: Decimal | null | undefined, zenMode: boolean): string {
  if (value == null) {
    return '—';
  }
  if (zenMode) {
    return '$••••';
  }
  const match = /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(value);
  if (!match?.[2]) {
    throw new TypeError('Expected a plain decimal money value');
  }
  const whole = match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (match[3] ?? '').padEnd(2, '0');
  const sign = match[1] ? '−' : '';
  return `${sign}$${whole}.${fraction}`;
}
