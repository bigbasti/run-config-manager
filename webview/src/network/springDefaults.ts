// Network-config tab helpers: documented Spring defaults, property grouping,
// and per-client observed timeout aggregation. Pure + jest-tested.
import type { NetworkExchange } from '../../../src/shared/networkTypes';
import type { NetConfig } from '../../../src/services/networkMonitoring/NetworkAgentMessage';
import { splitUrl } from './format';

export type BootMajor = 2 | 3;

/**
 * ONLY defaults that the official docs state explicitly. Keys whose appendix
 * "Default" cell is blank (e.g. server.tomcat.connection-timeout,
 * server.jetty.connection-idle-timeout, server.netty.connection-timeout,
 * server.undertow.no-request-timeout, spring.http.client.*, Feign timeouts,
 * gateway response-timeout) are intentionally absent → UI shows "not set".
 *
 * Boot 2.7: https://docs.spring.io/spring-boot/docs/2.7.x/reference/html/application-properties.html
 * Boot 3.3: https://docs.spring.io/spring-boot/3.3/appendix/application-properties/index.html
 * Boot 3.4: https://docs.spring.io/spring-boot/3.4/appendix/application-properties/index.html
 *   (server.shutdown default changed immediate → graceful in 3.4)
 * Gateway:  https://docs.spring.io/spring-cloud-gateway/reference/4.3/appendix.html
 *   ("The connect timeout in millis, the default is 30s.")
 */
export function springDefaults(bootMajor: BootMajor, bootMinor = 0): Readonly<Record<string, string>> {
  return {
    'server.port': '8080',
    'server.tomcat.threads.max': '200',
    'server.tomcat.max-connections': '8192',
    'server.tomcat.accept-count': '100',
    // Appendix: "When not set the connectionTimeout is used."
    'server.tomcat.keep-alive-timeout': 'connection-timeout',
    // Appendix: "When not specified, an infinite timeout is used."
    'server.netty.idle-timeout': 'infinite',
    // Appendix: "If this value is not set, the default timeout of the underlying implementation is used."
    'spring.mvc.async.request-timeout': 'container default',
    'spring.lifecycle.timeout-per-shutdown-phase': '30s',
    'server.shutdown': bootMajor === 3 && bootMinor >= 4 ? 'graceful' : 'immediate',
    'spring.cloud.gateway.httpclient.connect-timeout': '30s',
  };
}

/** Parses "3.2.1" → {major:3, minor:2}; anything else (incl. null) → Boot 3.0 table. */
export function bootVersion(v: string | null): { readonly major: BootMajor; readonly minor: number } {
  const m = /^(\d+)\.(\d+)/.exec(v ?? '');
  return { major: m?.[1] === '2' ? 2 : 3, minor: m ? Number(m[2]) : 0 };
}

export type SectionId = 'server' | 'client' | 'feign' | 'shutdown' | 'other';
export const SECTION_TITLES: Readonly<Record<SectionId, string>> = {
  server: 'Server (inbound) timeouts', client: 'Client (outbound) timeouts',
  feign: 'Feign / Gateway', shutdown: 'Shutdown', other: 'Other matched properties',
};

/** Fixed keys per section (mirrors the agent's ConfigSnapshot.KEYS). */
export const SECTION_KEYS: Readonly<Record<Exclude<SectionId, 'other'>, readonly string[]>> = {
  server: ['server.port', 'server.tomcat.connection-timeout', 'server.tomcat.keep-alive-timeout',
    'server.tomcat.threads.max', 'server.tomcat.max-connections', 'server.tomcat.accept-count',
    'server.jetty.connection-idle-timeout', 'server.netty.connection-timeout', 'server.netty.idle-timeout',
    'server.undertow.no-request-timeout', 'spring.mvc.async.request-timeout'],
  client: ['spring.http.client.connect-timeout', 'spring.http.client.read-timeout', 'spring.http.client.factory',
    'spring.http.reactiveclient.connect-timeout', 'spring.http.reactiveclient.read-timeout'],
  feign: ['spring.cloud.openfeign.client.config.default.connect-timeout', 'spring.cloud.openfeign.client.config.default.read-timeout',
    'feign.client.config.default.connectTimeout', 'feign.client.config.default.readTimeout',
    'spring.cloud.gateway.httpclient.connect-timeout', 'spring.cloud.gateway.httpclient.response-timeout'],
  shutdown: ['server.shutdown', 'spring.lifecycle.timeout-per-shutdown-phase'],
};

export interface ConfigRow {
  readonly key: string;
  readonly value: string | null;
  readonly source: string | null;
}

function sectionFor(key: string): SectionId {
  if (key.startsWith('spring.cloud.') || key.startsWith('feign.')) return 'feign';
  if (key.startsWith('spring.http.') || key.startsWith('spring.reactor.netty.')) return 'client';
  if (key.startsWith('server.') || key.startsWith('spring.mvc.') || key.startsWith('spring.webflux.')) return 'server';
  return 'other';
}

/** Every fixed key appears (value null when absent); extra properties land in their section. */
export function groupConfig(props: NetConfig['properties']): Record<SectionId, ConfigRow[]> {
  const byKey = new Map(props.map(p => [p.key, p]));
  const fixed = new Set(Object.values(SECTION_KEYS).flat());
  const out: Record<SectionId, ConfigRow[]> = { server: [], client: [], feign: [], shutdown: [], other: [] };
  for (const [section, keys] of Object.entries(SECTION_KEYS) as [Exclude<SectionId, 'other'>, readonly string[]][]) {
    out[section] = keys.map(key => ({ key, value: byKey.get(key)?.value ?? null, source: byKey.get(key)?.source ?? null }));
  }
  for (const p of props) {
    if (!fixed.has(p.key)) out[sectionFor(p.key)].push({ key: p.key, value: p.value, source: p.source });
  }
  return out;
}

export interface ObservedTimeouts {
  readonly client: string;
  readonly host: string;
  readonly connectMs: number | null;
  readonly readMs: number | null;
  readonly writeMs: number | null;
  readonly callMs: number | null;
  readonly connectionRequestMs: number | null;
  readonly count: number;
}

/** Distinct timeout tuples per outbound client+host, in first-seen order. */
export function aggregateTimeouts(exchanges: readonly NetworkExchange[]): ObservedTimeouts[] {
  const rows = new Map<string, ObservedTimeouts>();
  for (const ex of exchanges) {
    if (ex.direction !== 'outbound' || !ex.timeouts) continue;
    const t = ex.timeouts;
    const host = splitUrl(ex.url).host;
    const key = JSON.stringify([ex.client, host, t.connectMs, t.readMs, t.writeMs, t.callMs, t.connectionRequestMs]);
    const prev = rows.get(key);
    rows.set(key, prev ? { ...prev, count: prev.count + 1 } : { client: ex.client, host, ...t, count: 1 });
  }
  return Array.from(rows.values());
}
