import { toHar } from '../src/shared/har';
import type { NetworkExchange, NetworkMonitorSnapshot } from '../src/shared/networkTypes';

const exchange: NetworkExchange = {
  id: '1', parentId: null, direction: 'outbound', client: 'okhttp', method: 'GET',
  url: 'http://example.test/path?a=one+two&a=three', startTime: 0, thread: 'main',
  requestHeaders: [['Accept', 'application/json']], responseHeaders: [['X-Test', 'yes']],
  status: 200, error: null, durationMs: 12, ttfbMs: 8, requestBody: null,
  responseBody: null, remoteAddress: null, timeouts: null, state: 'complete',
};
const jsonBody = { contentType: 'application/json', size: 7, captured: 7, truncated: false, encoding: 'utf8' as const, text: '{"x":1}', skipped: null };
const snapshot = (exchanges: NetworkExchange[]): NetworkMonitorSnapshot => ({
  configId: 'cfg', status: 'live', hello: null, config: null, exchanges, dropped: 0, totalSeen: exchanges.length,
});

test('exports a complete GET as a HAR 1.2 entry', () => {
  expect(toHar(snapshot([exchange]), '1.2.3')).toEqual({ log: {
    version: '1.2', creator: { name: 'Run Configuration Manager', version: '1.2.3' }, pages: [],
    entries: [{
      startedDateTime: '1970-01-01T00:00:00.000Z', time: 12,
      request: { method: 'GET', url: exchange.url, httpVersion: 'HTTP/1.1', headers: [{ name: 'Accept', value: 'application/json' }], queryString: [{ name: 'a', value: 'one two' }, { name: 'a', value: 'three' }], cookies: [], headersSize: -1, bodySize: -1 },
      response: { status: 200, statusText: '', httpVersion: 'HTTP/1.1', headers: [{ name: 'X-Test', value: 'yes' }], cookies: [], content: { size: -1, mimeType: '' }, redirectURL: '', headersSize: -1, bodySize: -1 },
      cache: {}, timings: { send: 0, wait: 8, receive: 4 }, _direction: 'outbound', _client: 'okhttp', _error: null,
    }],
  } });
});

test('exports JSON post data and truncated response metadata', () => {
  const post = { ...exchange, method: 'POST', requestBody: jsonBody, responseBody: { ...jsonBody, truncated: true } };
  expect(toHar(snapshot([post]), '1')).toMatchObject({ log: { entries: [{
    request: { bodySize: 7, postData: { mimeType: 'application/json', text: '{"x":1}' } },
    response: { bodySize: 7, content: { size: 7, mimeType: 'application/json', text: '{"x":1}', comment: 'truncated' } },
  }] } });
});

test('exports error entries and excludes pending exchanges', () => {
  const failed: NetworkExchange = { ...exchange, state: 'error', status: null, error: 'timeout', ttfbMs: null };
  const pending: NetworkExchange = { ...exchange, id: '2', state: 'pending', durationMs: null };
  expect(toHar(snapshot([pending, failed]), '1')).toMatchObject({ log: { entries: [{
    response: { status: 0 }, timings: { send: 0, wait: 12, receive: 0 }, _error: 'timeout',
  }] } });
});

test('does not throw when a captured URL is invalid', () => {
  expect(toHar(snapshot([{ ...exchange, url: '/relative' }]), '1')).toMatchObject({ log: { entries: [{ request: { queryString: [] } }] } });
});
