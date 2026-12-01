import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { formatMoney } from '../../../components/layout/formatMoney';

// Renders AI-authored prose. The backend wraps every evidence-checked number as
// ⟦$:<decimal>⟧ (dollar) or ⟦R:<decimal>⟧ (R multiple); those become chips. In Zen
// mode dollar chips are masked, and any stray dollar figure the model wrote
// outside a marker is masked too, so no amount reaches the DOM.

const marker = /⟦([$R]):([^⟧]{1,48})⟧/g;
// Prefix: $123 / US$123.45 / USD 123.45 / $1.2k; suffix: 123.45 USD / 123.45 美元 / 123美元 / 1.2万美元.
// R multiples and percentages carry no currency and are never matched.
const strayDollar = /[-−+]?(?:(?:US\s?)?\$|(?<![A-Za-z])(?:USD|usd|Usd)\s?)\s?[-−+]?\d[\d,]*(?:\.\d+)?(?:[kKmMbB](?![A-Za-z])|[万亿])?|[-−+]?\d[\d,]*(?:\.\d+)?\s?(?:[kKmMbB]|[万亿])?\s?(?:美元|美金|USD(?![A-Za-z])|usd(?![A-Za-z])|Usd(?![A-Za-z]))/g;
const plainDecimal = /^-?\d+(?:\.\d+)?$/;

/** Masks dollar figures outside markers; percentages and R multiples are left intact. */
export function maskDollars(text: string): string {
  return text.replace(strayDollar, '$••••');
}

function dollarLabel(raw: string, zen: boolean) {
  const value = raw.trim().replace(/[$,]/g, '').replace('−', '-');
  if (zen) return '$••••';
  return plainDecimal.test(value) ? formatMoney(value, false) : raw.trim();
}

function rLabel(raw: string) {
  const value = raw.trim();
  return /r$/i.test(value) ? value : `${value}R`;
}

/** Inline AI text with verified-number chips. Whitespace and newlines are preserved by CSS. */
export function AIText({ text, zen }: { text: string; zen: boolean }) {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(marker)) {
    const at = match.index;
    if (at > last) {
      const chunk = text.slice(last, at);
      out.push(<Fragment key={key++}>{zen ? maskDollars(chunk) : chunk}</Fragment>);
    }
    const [, kind = '', raw = ''] = match;
    out.push(kind === '$'
      ? <span key={key++} className={`ai-num ai-num--usd${zen ? ' is-masked' : ''}`} title={zen ? '隐私模式已隐藏金额' : '已核验金额'}>{dollarLabel(raw, zen)}</span>
      : <span key={key++} className="ai-num ai-num--r" title="已核验 R 倍数">{rLabel(raw)}</span>);
    last = at + match[0].length;
  }
  if (last < text.length) {
    const tail = text.slice(last);
    out.push(<Fragment key={key++}>{zen ? maskDollars(tail) : tail}</Fragment>);
  }
  return <>{out}</>;
}
