import type { ReactNode } from 'react';
import { numberNodes } from '../../components/trade/AINumberText';

/*
 * Minimal Markdown renderer that builds React elements (never innerHTML).
 * Images are only rendered from the local attachment endpoint, so pasted notes
 * cannot make the browser fetch arbitrary third-party URLs.
 */
const localImage = /^\/api\/v1\/attachments\/[A-Za-z0-9_.-]+$/;
const safeLink = /^https?:\/\//i;
const inlinePattern = /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*/g;

/** Opt-in number chips: ⟦$:…⟧ / ⟦R:…⟧ markers and bare $ amounts, masked in Zen mode. */
export interface MarkdownNumbers { zen: boolean }

function inline(text: string, key: string, onImage?: (src: string, alt: string) => void, numbers?: MarkdownNumbers): ReactNode[] {
  const out: ReactNode[] = [];
  const plain = (segment: string, at: number) => { if (numbers) out.push(...numberNodes(segment, numbers.zen, `${key}-t${at}-`)); else out.push(segment); };
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const at = match.index;
    if (at > last) plain(text.slice(last, at), last);
    const id = `${key}-${index}`;
    index += 1;
    const [, imageAlt, imageSrc, linkText, linkHref, bold, code, em] = match;
    if (imageSrc !== undefined) {
      if (localImage.test(imageSrc)) {
        const alt = imageAlt || '截图';
        out.push(onImage
          ? <button key={id} type="button" className="jr-md-imgbtn" onClick={() => onImage(imageSrc, alt)} aria-label={`放大查看：${alt}`}>
            <img src={imageSrc} alt={alt} loading="lazy" decoding="async" />
          </button>
          : <img key={id} src={imageSrc} alt={alt} loading="lazy" decoding="async" />);
      } else {
        out.push(<span key={id} className="jr-md-blocked">[已拦截外部图片]</span>);
      }
    } else if (linkHref !== undefined) {
      out.push(safeLink.test(linkHref)
        ? <a key={id} href={linkHref} target="_blank" rel="noopener noreferrer">{linkText}</a>
        : <span key={id}>{linkText}</span>);
    } else if (bold !== undefined) out.push(<strong key={id}>{numbers ? numberNodes(bold, numbers.zen, `${id}-`) : bold}</strong>);
    else if (code !== undefined) out.push(<code key={id}>{code}</code>);
    else if (em !== undefined) out.push(<em key={id}>{em}</em>);
    last = at + match[0].length;
  }
  if (last < text.length) plain(text.slice(last), last);
  return out;
}

const headingTags = ['h3', 'h4', 'h5'] as const;

export function Markdown({ source, onImage, numbers }: { source: string; onImage?: (src: string, alt: string) => void; numbers?: MarkdownNumbers }) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const minHeading = Math.min(4, ...lines.map((entry) => /^(#{1,4})\s/.exec(entry)?.[1]?.length ?? 4));
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const key = `b${i}`;
    if (line.trim() === '') { i += 1; continue; }
    if (line.startsWith('```')) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').startsWith('```')) { body.push(lines[i] ?? ''); i += 1; }
      i += 1;
      blocks.push(<pre key={key}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = inline(heading[2] ?? '', key, onImage, numbers);
      // Rank headings relative to the shallowest one in the note, so the outline never skips a level.
      const rank = level - minHeading;
      const Tag = headingTags[Math.min(Math.max(rank, 0), 2)] ?? 'h5';
      blocks.push(<Tag key={key}>{content}</Tag>);
      i += 1;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i] ?? '')) {
        const text = (lines[i] ?? '').replace(/^\s*([-*]|\d+\.)\s+/, '');
        const task = /^\[( |x|X)\]\s+(.*)$/.exec(text);
        items.push(<li key={`${key}-${i}`}>{task
          ? <><input type="checkbox" className="jr-md-task" checked={task[1] !== ' '} readOnly disabled aria-label={task[1] === ' ' ? '未完成' : '已完成'} />{inline(task[2] ?? '', `${key}-${i}`, onImage, numbers)}</>
          : inline(text, `${key}-${i}`, onImage, numbers)}</li>);
        i += 1;
      }
      blocks.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) { quote.push((lines[i] ?? '').replace(/^>\s?/, '')); i += 1; }
      blocks.push(<blockquote key={key}>{inline(quote.join(' '), key, onImage, numbers)}</blockquote>);
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && !/^(#{1,4}\s|```|>|\s*([-*]|\d+\.)\s)/.test(lines[i] ?? '')) {
      paragraph.push(lines[i] ?? '');
      i += 1;
    }
    blocks.push(<p key={key}>{paragraph.flatMap((text, row) => row === 0 ? inline(text, `${key}-${row}`, onImage, numbers) : [<br key={`${key}-br${row}`} />, ...inline(text, `${key}-${row}`, onImage, numbers)])}</p>);
  }
  return <div className="jr-md">{blocks.length ? blocks : <p className="jr-muted">（空）</p>}</div>;
}

export function firstLine(markdown: string) {
  const line = markdown.split('\n').map((entry) => entry.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/^[#>*\-\s\d.]+/, '').trim()).find(Boolean);
  return line ?? '';
}

export function hasImage(markdown: string) { return /!\[[^\]]*\]\(\/api\/v1\/attachments\//.test(markdown); }
