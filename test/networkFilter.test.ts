import { filterExchanges, sortExchanges, waterfall, clientOptions, EMPTY_FILTER } from '../webview/src/network/filter';
import { formatBytes, splitUrl, formatClock } from '../webview/src/network/format';
import type { NetworkExchange } from '../src/shared/networkTypes';

const base: NetworkExchange = {
  id: 'a', parentId: null, direction: 'inbound', client: 'servlet', method: 'GET',
  url: 'http://localhost:8080/api/users?x=1', startTime: 1000, thread: 't', requestHeaders: [['Accept', 'application/json']],
  responseHeaders: [['X-Trace', 'abc-123']], status: 200, error: null, durationMs: 10, ttfbMs: 5,
  requestBody: null, responseBody: null, remoteAddress: null, timeouts: null, state: 'complete',
};
const ex = (o: Partial<NetworkExchange>): NetworkExchange => ({ ...base, ...o });
const list = [
  base,
  ex({ id: 'b', direction: 'outbound', client: 'okhttp', status: 404, startTime: 1005, durationMs: 30, url: 'https://svc/b' }),
  ex({ id: 'c', direction: 'outbound', client: 'okhttp', status: null, error: 'java.net.SocketTimeoutException: Read timed out', state: 'error', durationMs: null, startTime: 1002 }),
  ex({ id: 'd', status: null, state: 'pending', durationMs: null, startTime: 1020 }),
  ex({ id: 'e', status: 503, durationMs: 2, startTime: 1001 }),
];
const ids = (l: NetworkExchange[]) => l.map(e => e.id);

describe('filterExchanges', () => {
  it('search hits a response header value case-insensitively', () => {
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, search: 'ABC-1' }))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(ids(filterExchanges([base, ex({ id: 'z', responseHeaders: [] })], { ...EMPTY_FILTER, search: 'abc-123' }))).toEqual(['a']);
  });
  it('search matches method, status and url', () => {
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, search: '404' }))).toEqual(['b']);
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, search: 'svc/b' }))).toEqual(['b']);
  });
  it('combines direction, status and client chips', () => {
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, direction: 'outbound', status: '4xx', client: 'okhttp' }))).toEqual(['b']);
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, status: 'error' }))).toEqual(['c']);
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, status: 'pending' }))).toEqual(['d']);
    expect(ids(filterExchanges(list, { ...EMPTY_FILTER, direction: 'inbound', status: '5xx' }))).toEqual(['e']);
  });
  it('returns an empty array when nothing matches', () => {
    expect(filterExchanges(list, { ...EMPTY_FILTER, search: 'no-such-thing' })).toEqual([]);
  });
  it('lists distinct clients', () => {
    expect(clientOptions(list)).toEqual(['okhttp', 'servlet']);
  });
});

describe('sortExchanges', () => {
  it('sorts by duration asc and desc with nulls last', () => {
    expect(ids(sortExchanges(list, { key: 'duration', dir: 'asc' }))).toEqual(['e', 'a', 'b', 'c', 'd']);
    expect(ids(sortExchanges(list, { key: 'duration', dir: 'desc' }))).toEqual(['b', 'a', 'e', 'c', 'd']);
  });
  it('sorts by status with nulls last', () => {
    expect(ids(sortExchanges(list, { key: 'status', dir: 'desc' }))).toEqual(['e', 'b', 'a', 'c', 'd']);
  });
});

describe('formatBytes', () => {
  it.each([[0, '0 B'], [1023, '1023 B'], [1024, '1 KB'], [262144, '256 KB'], [1536, '1.5 KB'], [-1, '?']])('%d → %s', (n, s) => {
    expect(formatBytes(n)).toBe(s);
  });
});

describe('waterfall', () => {
  it('computes offsets and widths in % of the visible window', () => {
    const w = waterfall([ex({ id: 'x', startTime: 0, durationMs: 50 }), ex({ id: 'y', startTime: 50, durationMs: 50 })]);
    expect(w.get('x')).toEqual({ offsetPct: 0, widthPct: 50 });
    expect(w.get('y')).toEqual({ offsetPct: 50, widthPct: 50 });
  });
  it('handles an empty or zero-span window', () => {
    expect(waterfall([]).size).toBe(0);
    expect(waterfall([ex({ id: 'p', durationMs: null })]).get('p')).toEqual({ offsetPct: 0, widthPct: 100 });
  });
});

describe('url/time formatting', () => {
  it('splits host and path+query', () => {
    expect(splitUrl('http://h:1/a/b?q=1')).toEqual({ host: 'h:1', path: '/a/b?q=1' });
    expect(splitUrl('http://h')).toEqual({ host: 'h', path: '/' });
  });
  it('formats HH:mm:ss.SSS', () => {
    expect(formatClock(new Date(2024, 0, 1, 9, 5, 7, 42).getTime())).toBe('09:05:07.042');
  });
});
