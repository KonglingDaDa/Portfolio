import { MASK } from '../../components/charts/klineReplayModel';

/*
 * Privacy mode on the agent page hides every absolute price. Model text, prompts and raw responses can quote
 * prices, so in zen mode every number token that may be a price is masked. Kept visible: bar references
 * (K3, #5, TP1), percentages (62.5%), R multiples (1.5R) and small integers (3 根, 2 次).
 */
const NUMBER = /(?<![\w.])\d[\d,]*(?:\.\d+)?/g;

export function maskPrices(text: string, zen: boolean): string {
  if (!zen || !text) return text;
  return text.replace(NUMBER, (token: string, offset: number, whole: string) => {
    const after = whole.slice(offset + token.length).replace(/^\s/, '');
    if (/^(?:%|[Rr](?![A-Za-z]))/.test(after)) return token;
    const plain = token.replace(/,/g, '');
    if (!plain.includes('.') && plain.length < 3) return token;
    return MASK;
  });
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** JSON-shaped value as produced by the run DTOs (what 「复制 JSON」 serializes). */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function redactValue(v: JsonValue): JsonValue {
  if (typeof v === 'string') return DECIMAL.test(v.trim()) ? MASK : maskPrices(v, true);
  if (Array.isArray(v)) return v.map(redactValue);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x)]));
  return v;
}

/**
 * Deep copy for 「复制 JSON」: in zen mode decimal strings become the mask and free text runs through maskPrices.
 * Plain numbers (confidences, counts, sequence numbers, timestamps) are not prices and are kept.
 */
export function redactDeep(value: JsonValue, zen: boolean): JsonValue {
  return zen ? redactValue(value) : value;
}

/** Price text for the agent page: masked in zen mode, "—" for missing values. */
export function agentPrice(value: string | null | undefined, zen: boolean): string {
  if (value == null || value === '') return '—';
  return zen ? MASK : value.replace('-', '−');
}
