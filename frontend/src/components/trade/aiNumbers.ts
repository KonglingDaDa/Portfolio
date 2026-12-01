import type { Decimal } from '../../contracts/types';
import { formatMoney } from '../layout/formatMoney';

/*
 * AI free text marks every verifiable number as ⟦$:+903.75⟧ / ⟦R:+6.45R⟧ / ⟦%:62.5⟧. Bare dollar
 * amounts (+$123.45, -$93.25, $1,205) are caught as a fallback, so Zen mode can mask every amount
 * no matter whether the text came from the model, an import, or the user.
 */
export type NumberToken =
  | { kind: 'text'; text: string }
  | { kind: 'money'; plain: Decimal | null; plus: boolean; sign: -1 | 0 | 1 }
  | { kind: 'r' | 'pct'; text: string; sign: -1 | 0 | 1 };

const markerSource = String.raw`⟦\s*([$RrＲ%])\s*[:：]\s*([^⟧]{0,40}?)\s*⟧`;
const bareMoneySource = String.raw`(?<![\w$.])(?:([+\-−])\s?)?\$\s?([+\-−]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const tokenPattern = new RegExp(`${markerSource}|${bareMoneySource}`, 'gu');
const moneyProbe = new RegExp(`⟦\\s*\\$\\s*[:：]|${bareMoneySource}`, 'u');

function signOf(text: string): -1 | 0 | 1 {
  if (/^\s*[-−]/.test(text)) return -1;
  if (/^[+\-−]?\s*0*(?:\.0*)?\s*[R%]?$/u.test(text.trim())) return 0;
  return 1;
}

/** Normalizes "+1,205.5" / "−93.25" to a plain decimal string ("1205.5" / "-93.25"); null when unparsable. */
function plainMoney(raw: string): { plain: Decimal | null; plus: boolean; sign: -1 | 0 | 1 } {
  const compact = raw.replace(/[\s,$]/g, '').replace(/−/g, '-');
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(compact);
  if (!match) return { plain: null, plus: false, sign: 0 };
  const negative = match[1] === '-';
  const plain = `${negative ? '-' : ''}${match[2] ?? '0'}${match[3] ? `.${match[3]}` : ''}`;
  const zero = /^-?0+(?:\.0+)?$/.test(plain);
  return { plain, plus: match[1] === '+', sign: zero ? 0 : negative ? -1 : 1 };
}

export function tokenizeNumbers(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  let last = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const at = match.index;
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) });
    last = at + match[0].length;
    const [, markerKind, markerValue, barePrefix, bareInnerSign, bareWhole, bareFraction] = match;
    if (markerKind !== undefined) {
      const value = (markerValue ?? '').trim();
      if (markerKind === '$') out.push({ kind: 'money', ...plainMoney(value) });
      else if (markerKind === '%') out.push({ kind: 'pct', text: value.endsWith('%') ? value : `${value}%`, sign: signOf(value) });
      else {
        const body = value.replace(/[RＲr]$/u, '');
        out.push({ kind: 'r', text: `${body.replace(/^-/, '−')}R`, sign: signOf(body) });
      }
      continue;
    }
    const sign = barePrefix || bareInnerSign || '';
    out.push({ kind: 'money', ...plainMoney(`${sign}${bareWhole ?? ''}${bareFraction ? `.${bareFraction}` : ''}`) });
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** True when the text carries any dollar amount (marked or bare). */
export function hasMoneyText(text: string | null | undefined) {
  return Boolean(text) && moneyProbe.test(text ?? '');
}

export function moneyTokenText(token: Extract<NumberToken, { kind: 'money' }>, zen: boolean) {
  if (zen || token.plain === null) return formatMoney('0', true);
  const text = formatMoney(token.plain, false);
  return token.plus && token.sign > 0 ? `+${text}` : text;
}

/** Plain-string rendering (titles, aria labels, previews): markers resolved, amounts masked in Zen mode. */
export function plainNumberText(text: string, zen: boolean) {
  return tokenizeNumbers(text).map((token) => {
    if (token.kind === 'text') return token.text;
    if (token.kind === 'money') return moneyTokenText(token, zen);
    return token.text;
  }).join('');
}
