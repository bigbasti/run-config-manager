import type { NetworkExchange } from '../../../src/shared/networkTypes';
import type { ClientKind } from '../../../src/services/networkMonitoring/NetworkAgentMessage';
import { splitUrl } from './format';

export type DirectionFilter = 'all' | 'inbound' | 'outbound';
export type StatusFilter = 'all' | '2xx' | '3xx' | '4xx' | '5xx' | 'error' | 'pending';

export interface NetworkFilter {
  readonly search: string;
  readonly direction: DirectionFilter;
  readonly status: StatusFilter;
  readonly client: ClientKind | 'all';
}

export const EMPTY_FILTER: NetworkFilter = { search: '', direction: 'all', status: 'all', client: 'all' };

function statusMatches(ex: NetworkExchange, f: StatusFilter): boolean {
  const range = (lo: number) => ex.status != null && ex.status >= lo && ex.status < lo + 100;
  switch (f) {
    case 'all': return true;
    case '2xx': return range(200);
    case '3xx': return range(300);
    case '4xx': return range(400);
    case '5xx': return range(500);
    case 'error': return ex.error != null;
    case 'pending': return ex.state === 'pending';
    default: { const never: never = f; return never; }
  }
}

function searchMatches(ex: NetworkExchange, needle: string): boolean {
  if (!needle) return true;
  const hay = [ex.url, ex.method, ex.status == null ? '' : String(ex.status)];
  for (const [k, v] of ex.requestHeaders) hay.push(k, v);
  for (const [k, v] of ex.responseHeaders) hay.push(k, v);
  return hay.some(s => s.toLowerCase().includes(needle));
}

export function filterExchanges(list: readonly NetworkExchange[], filter: NetworkFilter): NetworkExchange[] {
  const needle = filter.search.trim().toLowerCase();
  return list.filter(ex =>
    (filter.direction === 'all' || ex.direction === filter.direction)
    && (filter.client === 'all' || ex.client === filter.client)
    && statusMatches(ex, filter.status)
    && searchMatches(ex, needle));
}

export function clientOptions(list: readonly NetworkExchange[]): ClientKind[] {
  return Array.from(new Set(list.map(ex => ex.client))).sort();
}

export type SortKey = 'direction' | 'method' | 'status' | 'host' | 'path' | 'client' | 'duration' | 'size' | 'start';
export interface SortSpec { readonly key: SortKey; readonly dir: 'asc' | 'desc' }

function sortValue(ex: NetworkExchange, key: SortKey): string | number | null {
  switch (key) {
    case 'direction': return ex.direction;
    case 'method': return ex.method;
    case 'status': return ex.status;
    case 'host': return splitUrl(ex.url).host;
    case 'path': return splitUrl(ex.url).path;
    case 'client': return ex.client;
    case 'duration': return ex.durationMs;
    case 'size': return ex.responseBody && ex.responseBody.size >= 0 ? ex.responseBody.size : null;
    case 'start': return ex.startTime;
    default: { const never: never = key; return never; }
  }
}

/** Stable sort; null values always sort last regardless of direction. */
export function sortExchanges(list: readonly NetworkExchange[], spec: SortSpec): NetworkExchange[] {
  const sign = spec.dir === 'asc' ? 1 : -1;
  return list
    .map((ex, i) => ({ ex, i, v: sortValue(ex, spec.key) }))
    .sort((a, b) => {
      if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v));
      return c === 0 ? a.i - b.i : c * sign;
    })
    .map(r => r.ex);
}

export interface WaterfallBar { readonly offsetPct: number; readonly widthPct: number }

/** Bars relative to the visible window's min start / max end (pending rows end at their start). */
export function waterfall(list: readonly NetworkExchange[]): Map<string, WaterfallBar> {
  const out = new Map<string, WaterfallBar>();
  if (list.length === 0) return out;
  const end = (ex: NetworkExchange) => ex.startTime + (ex.durationMs ?? 0);
  const min = Math.min(...list.map(ex => ex.startTime));
  const max = Math.max(...list.map(end));
  const span = max - min;
  for (const ex of list) {
    if (span <= 0) { out.set(ex.id, { offsetPct: 0, widthPct: 100 }); continue; }
    out.set(ex.id, { offsetPct: ((ex.startTime - min) / span) * 100, widthPct: ((end(ex) - ex.startTime) / span) * 100 });
  }
  return out;
}
