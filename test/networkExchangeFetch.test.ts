import { bodyRevision, isDetailLoading, needsFullExchange, withFetchedBodies } from '../webview/src/network/exchangeFetch';
import { toListSnapshot } from '../src/shared/networkSnapshot';
import type { NetworkExchange, NetworkMonitorSnapshot } from '../src/shared/networkTypes';

const body = (text: string) => ({ contentType: 'text/plain', size: text.length, captured: text.length, truncated: false, encoding: 'utf8' as const, text, skipped: null });
const full: NetworkExchange = { id: 'one', parentId: null, direction: 'outbound', client: 'okhttp', method: 'POST', url: 'http://h/', startTime: 0, thread: 'main',
  requestHeaders: [], responseHeaders: [], status: 200, error: null, durationMs: 1, ttfbMs: null, requestBody: body('req'), responseBody: body('res'),
  remoteAddress: null, timeouts: null, state: 'complete' };
const snapshot: NetworkMonitorSnapshot = { configId: 'c', status: 'live', hello: null, config: null, exchanges: [full], dropped: 0, totalSeen: 1 };
const listed = (ex: NetworkExchange = full) => toListSnapshot({ ...snapshot, exchanges: [ex] }).exchanges[0] as NetworkExchange;

describe('toListSnapshot', () => {
  test('strips text, keeps metadata, and leaves bodies without text and the source untouched', () => {
    const evicted = { ...body('x'), text: null, evicted: true };
    const out = toListSnapshot({ ...snapshot, exchanges: [full, { ...full, id: 'two', requestBody: null, responseBody: evicted }] });
    expect(out.exchanges[0]?.requestBody).toEqual({ ...body('req'), text: null, textOmitted: true });
    expect(out.exchanges[1]?.responseBody).toBe(evicted);
    expect(full.requestBody?.text).toBe('req');
  });
});

describe('exchange body fetching', () => {
  test('a stripped exchange needs a fetch and is loading until the matching revision arrives', () => {
    const ex = listed();
    expect(needsFullExchange(ex)).toBe(true);
    expect(needsFullExchange(full)).toBe(false);
    expect(isDetailLoading(ex, null)).toBe(true);
    expect(isDetailLoading(ex, { id: 'other', revision: bodyRevision(ex), exchange: full })).toBe(true);
    expect(isDetailLoading(ex, { id: 'one', revision: 'stale', exchange: full })).toBe(true);
    expect(isDetailLoading(ex, { id: 'one', revision: bodyRevision(ex), exchange: full })).toBe(false);
  });

  test('the revision changes when the exchange ends or a body arrives', () => {
    const pending = listed({ ...full, state: 'pending', status: null, requestBody: null, responseBody: null });
    const ended = listed({ ...full, responseBody: null });
    const withBody = listed();
    expect(new Set([bodyRevision(pending), bodyRevision(ended), bodyRevision(withBody)]).size).toBe(3);
    expect(bodyRevision(listed({ ...full, responseBody: { ...body('res'), text: null, evicted: true } }))).not.toBe(bodyRevision(withBody));
  });

  test('merges fetched bodies into the list row, keeping stale bodies during a refresh', () => {
    const ex = listed();
    const merged = withFetchedBodies(ex, { id: 'one', revision: 'older', exchange: full });
    expect(merged.requestBody?.text).toBe('req');
    expect(merged.responseBody?.text).toBe('res');
    expect(withFetchedBodies(ex, { id: 'other', revision: 'x', exchange: full })).toBe(ex);
    expect(withFetchedBodies(ex, { id: 'one', revision: 'x', exchange: null })).toBe(ex);
  });

  test('a body evicted after listing shows as evicted rather than loading forever', () => {
    const ex = listed();
    const evicted = { ...full, responseBody: { ...body('res'), text: null, evicted: true } };
    const merged = withFetchedBodies(ex, { id: 'one', revision: bodyRevision(ex), exchange: evicted });
    expect(merged.responseBody).toMatchObject({ text: null, evicted: true });
    expect(merged.responseBody?.textOmitted).toBeUndefined();
  });
});
