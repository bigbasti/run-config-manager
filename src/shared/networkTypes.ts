import type { ClientKind, NetBody, NetConfig, NetHello, NetTimeouts } from '../services/networkMonitoring/NetworkAgentMessage';

/**
 * `textOmitted` is set only on list snapshots posted to the webview: `text` was stripped to keep
 * the per-change post small and the full body must be fetched on demand.
 */
export type ExchangeBody = NetBody & { textOmitted?: true };

export interface NetworkExchange {
  id: string;
  parentId: string | null;
  direction: 'inbound' | 'outbound';
  client: ClientKind;
  method: string;
  url: string;
  startTime: number;
  thread: string;
  requestHeaders: [string, string][];
  responseHeaders: [string, string][];
  status: number | null;
  error: string | null;
  durationMs: number | null;
  ttfbMs: number | null;
  requestBody: ExchangeBody | null;
  responseBody: ExchangeBody | null;
  remoteAddress: string | null;
  timeouts: NetTimeouts | null;
  state: 'pending' | 'complete' | 'error';
}

export type NetworkConfigSnapshot = NetConfig;

export interface NetworkMonitorSnapshot {
  configId: string;
  status: 'connecting' | 'live' | 'lost' | 'stopped';
  hello: NetHello | null;
  config: NetworkConfigSnapshot | null;
  exchanges: NetworkExchange[];
  dropped: number;
  totalSeen: number;
}
