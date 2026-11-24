import { parseNetworkAgentLine } from '../src/services/networkMonitoring/NetworkAgentMessage';

const timeouts = { connectMs: 1000, readMs: 5000, writeMs: null, callMs: null, connectionRequestMs: null };
const body = { contentType: 'application/json', size: 2, captured: 2, truncated: false, encoding: 'utf8', text: '{}', skipped: null };
const messages = [
  { type: 'hello', id: 'cfg', pid: 123, javaVersion: '17', springBootVersion: null, agentVersion: '1.0.0' },
  { type: 'start', x: 'x1', parentId: null, direction: 'outbound', client: 'okhttp', method: 'GET', url: 'http://example.test', startTime: 123, thread: 'main', requestHeaders: [['Accept', '*/*']], timeouts },
  { type: 'end', x: 'x1', status: 200, error: null, durationMs: 12.5, ttfbMs: 10, responseHeaders: [], requestBody: null, responseBody: body, remoteAddress: null },
  { type: 'body', x: 'x1', which: 'response', body },
  { type: 'config', springBootVersion: null, serverPort: '8080', contextPath: '', properties: [{ key: 'p', value: '1', source: 'app' }], system: [{ key: 'proxy', value: 'host' }] },
  { type: 'stats', queued: 0, dropped: 2 },
];

describe('parseNetworkAgentLine', () => {
  test.each(messages)('parses a $type message', value => {
    expect(parseNetworkAgentLine(JSON.stringify(value))).toEqual(value);
  });

  test.each(['{"type":"start"', '{"type":"nope"}', 'null', '[]', '{}'])('rejects invalid line %s', line => {
    expect(parseNetworkAgentLine(line)).toBeNull();
  });

  test.each(messages)('rejects missing required fields for $type', value => {
    const { type } = value;
    expect(parseNetworkAgentLine(JSON.stringify({ type }))).toBeNull();
  });

  test.each([undefined, null, timeouts])('accepts end timeouts %p', value => {
    const end = { ...messages[2], timeouts: value };
    expect(parseNetworkAgentLine(JSON.stringify(end))).toEqual(JSON.parse(JSON.stringify(end)));
  });

  test.each([
    ['URLConnection-shaped', { connectMs: 2000, readMs: 5000 }, { ...timeouts, connectMs: 2000, readMs: 5000 }],
    ['empty', {}, { connectMs: null, readMs: null, writeMs: null, callMs: null, connectionRequestMs: null }],
    ['full', timeouts, timeouts],
  ])('normalises %s start timeouts to all five keys', (_name, input, expected) => {
    const parsed = parseNetworkAgentLine(JSON.stringify({ ...messages[1], timeouts: input }));
    expect(parsed).toEqual({ ...messages[1], timeouts: expected });
  });

  test('rejects malformed nested fields', () => {
    expect(parseNetworkAgentLine(JSON.stringify({ ...messages[1], requestHeaders: [['name']] }))).toBeNull();
    expect(parseNetworkAgentLine(JSON.stringify({ ...messages[2], timeouts: { connectMs: '1' } }))).toBeNull();
    expect(parseNetworkAgentLine(JSON.stringify({ ...messages[3], body: { ...body, encoding: 'base64' } }))).toBeNull();
  });

  test('accepts extension-side eviction marker', () => {
    const value = { ...messages[3], body: { ...body, text: null, evicted: true } };
    expect(parseNetworkAgentLine(JSON.stringify(value))).toEqual(value);
  });
});
