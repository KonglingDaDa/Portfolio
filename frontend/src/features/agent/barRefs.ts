/*
 * Bar-number references in model text ("K12", "K1-K5", "K44–K34", "K3 至 K1"). Parsing runs on the already
 * privacy-masked text, so a focus chip can never re-expose a price. Pure, covered by Vitest.
 */

/** One chart focus request: closed bars K`fromSeq`..K`toSeq` (fromSeq ≥ toSeq is allowed, order is kept for labels). */
export interface BarFocus { fromSeq: number; toSeq: number; label: string }

export type BarRefPart = { kind: 'text'; text: string } | { kind: 'ref'; text: string; focus: BarFocus };

const BAR_REF = /\bK(\d+)(?:\s*[-–~至到]\s*K?(\d+))?\b/g;
/** Clause-level prefixes indicating post-snapshot / refreshed bars rather than the frozen snapshot's K1..Kn. */
const REFRESH_QUALIFIER = /(?:[+]|R\+|(?:刷新|最新|新增?|新收)[^。！？；;.!?\n]{0,16})$/i;
const MAX_SEQ = 2000;

/** Canonical label for a focus: "K7" or "K5–K1". */
export function focusLabel(fromSeq: number, toSeq: number): string {
  return fromSeq === toSeq ? `K${fromSeq}` : `K${fromSeq}–K${toSeq}`;
}

/** Splits text into plain runs and K# references (K0, refreshed qualifiers, and absurd numbers stay plain text). */
export function splitBarRefs(text: string): BarRefPart[] {
  const out: BarRefPart[] = [];
  let last = 0;
  for (const match of text.matchAll(BAR_REF)) {
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    const at = match.index ?? 0;
    if (!(from > 0 && to > 0 && from <= MAX_SEQ && to <= MAX_SEQ)) continue;
    if (REFRESH_QUALIFIER.test(text.slice(Math.max(0, at - 10), at))) continue;
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) });
    out.push({ kind: 'ref', text: match[0], focus: { fromSeq: from, toSeq: to, label: focusLabel(from, to) } });
    last = at + match[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** First K# reference in a text ("K1-K5" in a bar_range), or null. */
export function parseBarRange(text: string | null | undefined): BarFocus | null {
  if (!text) return null;
  const ref = splitBarRefs(text).find((p) => p.kind === 'ref');
  return ref && ref.kind === 'ref' ? ref.focus : null;
}

/** Focus for a trace node: explicit bar_from / bar_to win over the free-text bar_range. */
export function nodeFocus(node: { bar_from: number | null; bar_to: number | null; bar_range: string }): BarFocus | null {
  const { bar_from: from, bar_to: to } = node;
  if (from != null && from > 0) {
    const end = to != null && to > 0 ? to : from;
    return { fromSeq: from, toSeq: end, label: focusLabel(from, end) };
  }
  return parseBarRange(node.bar_range);
}
