import { toCurl } from '../src/shared/curl';
import type { NetworkExchange } from '../src/shared/networkTypes';

const exchange: NetworkExchange = {
  id: '1', parentId: null, direction: 'outbound', client: 'okhttp', method: 'POST',
  url: "https://example.test/it's?token=***", startTime: 0, thread: 'main',
  requestHeaders: [['Host', 'example.test'], ['CONTENT-LENGTH', '4'], ['X-Note', "it's"], ['Authorization', '***']],
  responseHeaders: [], status: 200, error: null, durationMs: 1, ttfbMs: null,
  requestBody: { contentType: 'text/plain', size: 4, captured: 4, truncated: false, encoding: 'utf8', text: "it's", skipped: null },
  responseBody: null, remoteAddress: null, timeouts: null, state: 'complete',
};

test('escapes quotes and filters host and content length headers', () => {
  expect(toCurl(exchange)).toBe("curl -X 'POST' 'https://example.test/it'\\''s?token=***' \\\n  -H 'X-Note: it'\\''s' \\\n  -H 'Authorization: ***' \\\n  --data-raw 'it'\\''s'");
});

test('quotes a method carrying shell metacharacters', () => {
  const command = toCurl({ ...exchange, method: 'GET|touch$IFS/tmp/pwn', requestBody: null });
  expect(command).toBe("curl -X 'GET|touch$IFS/tmp/pwn' 'https://example.test/it'\\''s?token=***' \\\n  -H 'X-Note: it'\\''s' \\\n  -H 'Authorization: ***'");
  expect(toCurl({ ...exchange, method: "GET'; rm -rf ~; '", requestBody: null })).toMatch(/^curl -X 'GET'\\''; rm -rf ~; '\\''' /);
});

test('reports truncation when the request body was truncated', () => {
  expect(toCurl({ ...exchange, requestBody: { ...exchange.requestBody!, truncated: true } })).toContain('\n# body omitted (truncated)');
});

test('reports binary bodies when capture was skipped', () => {
  expect(toCurl({ ...exchange, requestBody: { ...exchange.requestBody!, text: null, skipped: 'binary' } })).toContain('\n# body omitted (binary)');
});
