import { parseQuery, parseForm, formatXml, prettyBody, bodyBanner, timeoutHint } from '../webview/src/network/payload';
import { statusText, formatBytes } from '../webview/src/network/format';
import type { NetBody } from '../src/services/networkMonitoring/NetworkAgentMessage';

describe('parseQuery', () => {
  it('keeps duplicates, decodes + and percent escapes, keeps masked values', () => {
    expect(parseQuery('http://h/p?a=one+two&a=%C3%A4&token=***&flag#frag')).toEqual([
      { name: 'a', value: 'one two' }, { name: 'a', value: 'ä' }, { name: 'token', value: '***' }, { name: 'flag', value: '' },
    ]);
  });
  it('returns [] without a query and tolerates bad escapes', () => {
    expect(parseQuery('http://h/p')).toEqual([]);
    expect(parseQuery('http://h/?x=%E0%A4%A')).toEqual([{ name: 'x', value: '%E0%A4%A' }]);
  });
});

describe('parseForm', () => {
  it('parses urlencoded bodies', () => {
    expect(parseForm('user=a+b&password=***&')).toEqual([{ name: 'user', value: 'a b' }, { name: 'password', value: '***' }]);
    expect(parseForm('')).toEqual([]);
  });
});

describe('formatXml', () => {
  it('indents nested, self-closing and text nodes', () => {
    expect(formatXml('<?xml version="1.0"?><a><b x="1"/><c>text</c><d><e>v</e></d></a>')).toBe(
      '<?xml version="1.0"?>\n<a>\n  <b x="1"/>\n  <c>text</c>\n  <d>\n    <e>v</e>\n  </d>\n</a>');
  });
  it('returns malformed input unchanged', () => {
    expect(formatXml('<a><b></a>')).toBe('<a><b></a>');
    expect(formatXml('<a>')).toBe('<a>');
  });
});

describe('prettyBody', () => {
  it('pretty-prints JSON and falls back to raw on parse error', () => {
    expect(prettyBody('{"a":1}', 'application/json; charset=utf-8')).toBe('{\n  "a": 1\n}');
    expect(prettyBody('{bad', 'application/problem+json')).toBe('{bad');
    expect(prettyBody('plain', 'text/plain')).toBe('plain');
  });
});

describe('statusText', () => {
  it.each([[200, 'OK'], [404, 'Not Found'], [504, 'Gateway Timeout'], [599, '']])('%d → %s', (c, s) => expect(statusText(c)).toBe(s));
});

describe('timeoutHint', () => {
  it('maps timeout errors to the matching field', () => {
    expect(timeoutHint('java.net.SocketTimeoutException: connect timed out')).toBe('connectMs');
    expect(timeoutHint('java.net.http.HttpConnectTimeoutException: HTTP connect timed out')).toBe('connectMs');
    expect(timeoutHint('java.net.SocketTimeoutException: Read timed out')).toBe('readMs');
    expect(timeoutHint('ReadTimeoutException')).toBe('readMs');
    expect(timeoutHint('java.net.ConnectException: Connection refused')).toBeNull();
    expect(timeoutHint(null)).toBeNull();
  });
});

describe('bodyBanner', () => {
  const b: NetBody = { contentType: 'text/plain', size: 300000, captured: 262144, truncated: false, encoding: 'utf8', text: 'x', skipped: null };
  it('describes each non-shown state', () => {
    expect(bodyBanner(b, formatBytes)).toBeNull();
    expect(bodyBanner({ ...b, truncated: true }, formatBytes)).toBe('Truncated — showing first 256 KB of 293 KB');
    expect(bodyBanner({ ...b, skipped: 'binary', size: 2048 }, formatBytes)).toBe('Binary body (2 KB) not captured');
    expect(bodyBanner({ ...b, skipped: 'unsupported' }, formatBytes)).toBe('Body not captured for this client');
    expect(bodyBanner({ ...b, skipped: 'compressed-truncated' }, formatBytes)).toBe('Compressed body truncated — not shown');
    expect(bodyBanner({ ...b, text: null, evicted: true }, formatBytes)).toBe('Evicted from memory (50 MB limit)');
  });
});
