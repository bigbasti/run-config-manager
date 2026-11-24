import { aggregateTimeouts, springDefaults, groupConfig, bootVersion, SECTION_KEYS } from '../webview/src/network/springDefaults';
import type { NetworkExchange } from '../src/shared/networkTypes';

const t = { connectMs: 1000, readMs: 5000, writeMs: null, callMs: null, connectionRequestMs: null };
const ex = (o: Partial<NetworkExchange>): NetworkExchange => ({
  id: '1', parentId: null, direction: 'outbound', client: 'okhttp', method: 'GET', url: 'http://svc:81/x',
  startTime: 0, thread: 't', requestHeaders: [], responseHeaders: [], status: 200, error: null, durationMs: 1,
  ttfbMs: null, requestBody: null, responseBody: null, remoteAddress: null, timeouts: t, state: 'complete', ...o,
});

describe('aggregateTimeouts', () => {
  it('dedups per client+host+values, skips inbound and null timeouts', () => {
    const rows = aggregateTimeouts([
      ex({ id: '1' }), ex({ id: '2', url: 'http://svc:81/y' }),
      ex({ id: '3', timeouts: { ...t, readMs: null } }),
      ex({ id: '4', client: 'jdk-httpclient' }),
      ex({ id: '5', direction: 'inbound', client: 'servlet' }),
      ex({ id: '6', timeouts: null }),
    ]);
    expect(rows).toEqual([
      { client: 'okhttp', host: 'svc:81', ...t, count: 2 },
      { client: 'okhttp', host: 'svc:81', ...t, readMs: null, count: 1 },
      { client: 'jdk-httpclient', host: 'svc:81', ...t, count: 1 },
    ]);
  });
});

describe('springDefaults', () => {
  it('returns documented defaults only', () => {
    const d3 = springDefaults(3);
    expect(d3['server.tomcat.threads.max']).toBe('200');
    expect(d3['server.tomcat.max-connections']).toBe('8192');
    expect(d3['server.tomcat.accept-count']).toBe('100');
    expect(d3['spring.lifecycle.timeout-per-shutdown-phase']).toBe('30s');
    expect(d3['server.tomcat.connection-timeout']).toBeUndefined();
    expect(d3['spring.http.client.read-timeout']).toBeUndefined();
  });
  it('server.shutdown flips to graceful in Boot 3.4+', () => {
    expect(springDefaults(2, 7)['server.shutdown']).toBe('immediate');
    expect(springDefaults(3, 3)['server.shutdown']).toBe('immediate');
    expect(springDefaults(3, 4)['server.shutdown']).toBe('graceful');
  });
  it('parses boot versions', () => {
    expect(bootVersion('2.7.18')).toEqual({ major: 2, minor: 7 });
    expect(bootVersion('3.4.1')).toEqual({ major: 3, minor: 4 });
    expect(bootVersion(null)).toEqual({ major: 3, minor: 0 });
  });
});

describe('groupConfig', () => {
  it('empty input → fixed keys present as not set, other empty', () => {
    const g = groupConfig([]);
    expect(g.server.map(r => r.key)).toEqual(SECTION_KEYS.server);
    expect(g.server.every(r => r.value === null && r.source === null)).toBe(true);
    expect(g.other).toEqual([]);
  });
  it('fills fixed keys and routes extra properties by prefix', () => {
    const g = groupConfig([
      { key: 'server.tomcat.connection-timeout', value: '20s', source: 'application.yml' },
      { key: 'spring.cloud.openfeign.client.config.foo.read-timeout', value: '1s', source: 'a' },
      { key: 'spring.reactor.netty.pool.max-idle-time', value: '5s', source: 'a' },
      { key: 'resilience4j.timelimiter.instances.x.timeout-duration', value: '2s', source: 'a' },
      { key: 'server.tomcat.keep-alive-timeout', value: '30s', source: 'b' },
    ]);
    expect(g.server.find(r => r.key === 'server.tomcat.connection-timeout')).toEqual({ key: 'server.tomcat.connection-timeout', value: '20s', source: 'application.yml' });
    expect(g.feign.map(r => r.key)).toContain('spring.cloud.openfeign.client.config.foo.read-timeout');
    expect(g.client.map(r => r.key)).toContain('spring.reactor.netty.pool.max-idle-time');
    expect(g.other.map(r => r.key)).toEqual(['resilience4j.timelimiter.instances.x.timeout-duration']);
    expect(g.server.filter(r => r.key === 'server.tomcat.keep-alive-timeout')).toHaveLength(1);
  });
});
