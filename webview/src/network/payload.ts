// Pure body/payload helpers for the exchange detail pane.
import type { NetBody } from '../../../src/services/networkMonitoring/NetworkAgentMessage';

export interface Param { readonly name: string; readonly value: string }

function decode(s: string): string {
  const plus = s.replace(/\+/g, ' ');
  try { return decodeURIComponent(plus); } catch (e) {
    if (e instanceof URIError) return plus;
    throw e;
  }
}

export function parseForm(text: string): Param[] {
  if (!text) return [];
  return text.split('&').filter(p => p.length > 0).map(pair => {
    const i = pair.indexOf('=');
    return i < 0 ? { name: decode(pair), value: '' } : { name: decode(pair.slice(0, i)), value: decode(pair.slice(i + 1)) };
  });
}

export function parseQuery(url: string): Param[] {
  const q = url.indexOf('?');
  if (q < 0) return [];
  const hash = url.indexOf('#', q);
  return parseForm(url.slice(q + 1, hash < 0 ? undefined : hash));
}

/** Indents well-formed XML; returns the input unchanged when tags don't balance. */
export function formatXml(xml: string): string {
  const tokens = xml.split(/(<[^>]+>)/).map(t => t.trim()).filter(t => t.length > 0);
  const lines: string[] = [];
  const stack: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? '';
    const indent = '  '.repeat(stack.length);
    if (!t.startsWith('<')) { lines.push(indent + t); continue; }
    if (/^<[?!]/.test(t) || t.endsWith('/>')) { lines.push(indent + t); continue; }
    const close = /^<\/\s*([^\s>]+)/.exec(t);
    if (close) {
      if (stack.pop() !== close[1]) return xml;
      lines.push('  '.repeat(stack.length) + t);
      continue;
    }
    const open = /^<\s*([^\s/>]+)/.exec(t);
    if (!open?.[1]) return xml;
    const text = tokens[i + 1];
    const next = tokens[i + 2];
    if (text !== undefined && !text.startsWith('<') && next === `</${open[1]}>`) {
      lines.push(indent + t + text + next);
      i += 2;
      continue;
    }
    lines.push(indent + t);
    stack.push(open[1]);
  }
  return stack.length === 0 && lines.length > 0 ? lines.join('\n') : xml;
}

export type BodyKind = 'json' | 'xml' | 'form' | 'text';

export function bodyKind(contentType: string | null): BodyKind {
  const ct = (contentType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
  if (ct === 'application/x-www-form-urlencoded') return 'form';
  if (ct.includes('json')) return 'json';
  if (ct.includes('xml')) return 'xml';
  return 'text';
}

export function prettyBody(text: string, contentType: string | null): string {
  const kind = bodyKind(contentType);
  switch (kind) {
    case 'json':
      try { return JSON.stringify(JSON.parse(text), null, 2); } catch (e) {
        if (e instanceof SyntaxError) return text;
        throw e;
      }
    case 'xml': return formatXml(text);
    case 'form':
    case 'text': return text;
    default: { const never: never = kind; return never; }
  }
}

/** Banner text for a body that isn't (fully) shown, or null. */
export function bodyBanner(body: NetBody, format: (n: number) => string): string | null {
  if (body.evicted) return 'Evicted from memory (50 MB limit)';
  switch (body.skipped) {
    case 'binary': return `Binary body (${format(body.size)}) not captured`;
    case 'unsupported': return 'Body not captured for this client';
    case 'compressed-truncated': return 'Compressed body truncated — not shown';
    case null: return body.truncated ? `Truncated — showing first 256 KB of ${format(body.size)}` : null;
    default: { const never: never = body.skipped; return never; }
  }
}

export type TimeoutField = 'connectMs' | 'readMs';

/** Which per-exchange timeout most likely fired, from the error text. */
export function timeoutHint(error: string | null): TimeoutField | null {
  if (!error || !/timeout|timed out/i.test(error)) return null;
  return /connect/i.test(error) ? 'connectMs' : 'readMs';
}
