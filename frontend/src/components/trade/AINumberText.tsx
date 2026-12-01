import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { moneyTokenText, tokenizeNumbers } from './aiNumbers';
import type { NumberToken } from './aiNumbers';
import './trade.css';

const toneOf = (sign: -1 | 0 | 1) => (sign > 0 ? ' is-pos' : sign < 0 ? ' is-neg' : '');

function chip(token: Exclude<NumberToken, { kind: 'text' }>, zen: boolean, key: string) {
  if (token.kind === 'money') {
    const masked = zen || token.plain === null;
    return <span key={key} className={`tx-num is-money${masked ? ' is-masked' : toneOf(token.sign)}`}
      {...(masked ? { 'aria-label': '金额已隐藏', title: '隐私模式：金额已隐藏' } : {})}>{moneyTokenText(token, zen)}</span>;
  }
  return <span key={key} className={`tx-num is-${token.kind}${toneOf(token.sign)}`}>{token.text}</span>;
}

/** Inline nodes for one line of text: numbers become tabular chips, amounts are masked in Zen mode. */
export function numberNodes(text: string, zen: boolean, keyPrefix = 'n'): ReactNode[] {
  return tokenizeNumbers(text).map((token, index) => token.kind === 'text'
    ? <Fragment key={`${keyPrefix}${index}`}>{token.text}</Fragment>
    : chip(token, zen, `${keyPrefix}${index}`));
}

/**
 * Renders AI or user text with ⟦$:…⟧ / ⟦R:…⟧ markers and bare $ amounts as monospace number chips.
 * With `multiline`, blank lines start paragraphs and single newlines break lines.
 */
export function AINumberText({ text, zen, multiline = false, className }: { text: string; zen: boolean; multiline?: boolean; className?: string }) {
  if (!multiline) return <span className={className}>{numberNodes(text, zen)}</span>;
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((entry) => entry.trim()).filter(Boolean);
  return <div className={`tx-prose${className ? ` ${className}` : ''}`}>
    {paragraphs.map((paragraph, index) => <p key={index}>{paragraph.split('\n').flatMap((line, row) => row === 0
      ? numberNodes(line, zen, `p${index}r${row}-`)
      : [<br key={`p${index}br${row}`} />, ...numberNodes(line, zen, `p${index}r${row}-`)])}</p>)}
  </div>;
}
