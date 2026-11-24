import * as net from 'net';
import * as vscode from 'vscode';
import { log } from '../utils/logger';
import { parseNetworkAgentLine } from './networkMonitoring/NetworkAgentMessage';
import type { NetBody, NetworkAgentMessage } from './networkMonitoring/NetworkAgentMessage';
import type { NetworkExchange, NetworkMonitorSnapshot } from '../shared/networkTypes';

export interface NetworkMonitoringState {
  readonly configId: string;
  readonly status: 'connecting' | 'live' | 'lost';
  readonly startTime: number;
  readonly exchangeCount: number;
  readonly errorCount: number;
}

export interface NetworkMonitoringLimits {
  readonly maxExchanges: number;
  readonly maxBodyBytes: number;
  /** Max unterminated line length, in UTF-16 code units (never more than the UTF-8 byte count). */
  readonly maxLineBytes?: number;
  readonly helloTimeoutMs?: number;
}

interface Entry {
  readonly configId: string;
  status: NetworkMonitorSnapshot['status'];
  readonly startTime: number;
  hello: NetworkMonitorSnapshot['hello'];
  config: NetworkMonitorSnapshot['config'];
  readonly exchanges: Map<string, NetworkExchange>;
  dropped: number;
  totalSeen: number;
  bodyBytes: number;
  socket: net.Socket | null;
  lastEvent: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_LIMITS: NetworkMonitoringLimits = { maxExchanges: 1000, maxBodyBytes: 50 * 1024 * 1024 };
const EVENT_INTERVAL_MS = 100;
// A legitimate line carries at most two 256 KiB bodies; JSON escaping can inflate that a few times.
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 5000;
const bytes = (body: NetBody | null): number => body?.text == null ? 0 : Buffer.byteLength(body.text, 'utf8');

export class NetworkMonitoringService {
  private readonly entries = new Map<string, Entry>();
  private readonly sockets = new Set<net.Socket>();
  private readonly emitter = new vscode.EventEmitter<string>();
  readonly onChanged = this.emitter.event;
  private server: net.Server | null = null;
  private listenPromise: Promise<number> | undefined;

  constructor(private readonly extensionUri: vscode.Uri, private readonly limits: NetworkMonitoringLimits = DEFAULT_LIMITS) {}

  get agentPath(): string {
    return vscode.Uri.joinPath(this.extensionUri, 'media', 'agent', 'rcm-network-agent.jar').fsPath;
  }

  listenPort(): Promise<number> {
    if (this.listenPromise) return this.listenPromise;
    const server = net.createServer(socket => this.onConnection(socket));
    this.server = server;
    server.on('error', error => log.warn(`NetworkMonitoring server error: ${error.message}`));
    this.listenPromise = new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        const address = server.address();
        if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('Network monitoring server has no TCP address'));
      });
    });
    return this.listenPromise;
  }

  expect(configId: string): void {
    const previous = this.entries.get(configId);
    if (previous) {
      if (previous.timer) clearTimeout(previous.timer);
      previous.socket?.destroy();
    }
    const entry: Entry = {
      configId, status: 'connecting', startTime: Date.now(), hello: null, config: null,
      exchanges: new Map(), dropped: 0, totalSeen: 0, bodyBytes: 0, socket: null,
      lastEvent: previous?.lastEvent ?? 0, timer: null,
    };
    this.entries.set(configId, entry);
    this.changed(entry);
  }

  snapshot(configId: string): NetworkMonitorSnapshot | undefined {
    const entry = this.entries.get(configId);
    if (!entry) return undefined;
    return { configId, status: entry.status, hello: entry.hello, config: entry.config,
      exchanges: Array.from(entry.exchanges.values()), dropped: entry.dropped, totalSeen: entry.totalSeen };
  }

  state(configId: string): NetworkMonitoringState | undefined {
    const entry = this.entries.get(configId);
    if (!entry || entry.status === 'stopped') return undefined;
    const errorCount = Array.from(entry.exchanges.values()).filter(exchange =>
      exchange.state === 'error' || (exchange.status !== null && exchange.status >= 400)).length;
    return { configId, status: entry.status, startTime: entry.startTime, exchangeCount: entry.exchanges.size, errorCount };
  }

  clear(configId: string): void {
    const entry = this.entries.get(configId);
    if (!entry) return;
    entry.exchanges.clear();
    entry.bodyBytes = 0;
    this.changed(entry);
  }

  detach(configId: string): void {
    const entry = this.entries.get(configId);
    if (!entry) return;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    const socket = entry.socket;
    entry.socket = null;
    entry.status = 'stopped';
    socket?.destroy();
    this.changed(entry);
  }

  forget(configId: string): void {
    const entry = this.entries.get(configId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.socket?.destroy();
    this.entries.delete(configId);
  }

  dispose(): void {
    for (const entry of this.entries.values()) if (entry.timer) clearTimeout(entry.timer);
    this.entries.clear();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.server?.close();
    this.server = null;
    this.emitter.dispose();
  }

  private changed(entry: Entry): void {
    if (entry.timer) return;
    const delay = Math.max(0, EVENT_INTERVAL_MS - (Date.now() - entry.lastEvent));
    if (delay === 0) {
      entry.lastEvent = Date.now();
      this.emitter.fire(entry.configId);
    } else {
      entry.timer = setTimeout(() => {
        entry.timer = null;
        entry.lastEvent = Date.now();
        this.emitter.fire(entry.configId);
      }, delay);
    }
  }

  private onConnection(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    let bound: Entry | null = null;
    let buffer = '';
    // The loopback port is unauthenticated: a peer that never identifies itself, or streams
    // an endless line, must not hold a socket or grow extension-host memory indefinitely.
    const helloTimer = setTimeout(() => { if (!bound) socket.destroy(); }, this.limits.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    socket.on('data', (data: string) => {
      buffer += data;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        const msg = parseNetworkAgentLine(line);
        if (!bound) {
          if (!msg || msg.type !== 'hello') { socket.destroy(); return; }
          const entry = this.entries.get(msg.id);
          if (!entry || entry.status === 'stopped' || (entry.socket && entry.status !== 'lost')) { socket.destroy(); return; }
          clearTimeout(helloTimer);
          entry.socket?.destroy();
          bound = entry;
          entry.socket = socket;
          entry.hello = msg;
          entry.status = 'live';
          this.changed(entry);
        } else if (msg && bound.socket === socket) {
          this.applyMessage(bound, msg);
        }
        index = buffer.indexOf('\n');
      }
      if (buffer.length > (this.limits.maxLineBytes ?? MAX_LINE_BYTES)) { buffer = ''; socket.destroy(); }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(helloTimer);
      this.sockets.delete(socket);
      if (bound && bound.socket === socket && this.entries.get(bound.configId) === bound) {
        bound.socket = null;
        bound.status = 'lost';
        this.changed(bound);
      }
    });
  }

  private applyMessage(entry: Entry, msg: NetworkAgentMessage): void {
    switch (msg.type) {
      case 'hello': return;
      case 'start': {
        const old = entry.exchanges.get(msg.x);
        if (old) { entry.bodyBytes -= bytes(old.requestBody) + bytes(old.responseBody); entry.exchanges.delete(msg.x); }
        entry.exchanges.set(msg.x, {
          id: msg.x, parentId: msg.parentId, direction: msg.direction, client: msg.client,
          method: msg.method, url: msg.url, startTime: msg.startTime, thread: msg.thread,
          requestHeaders: msg.requestHeaders, responseHeaders: [], status: null, error: null,
          durationMs: null, ttfbMs: null, requestBody: null, responseBody: null,
          remoteAddress: null, timeouts: msg.timeouts, state: 'pending',
        });
        entry.totalSeen++;
        break;
      }
      case 'end': {
        const exchange = entry.exchanges.get(msg.x);
        if (!exchange) return;
        entry.bodyBytes -= bytes(exchange.requestBody) + bytes(exchange.responseBody);
        const updated: NetworkExchange = { ...exchange, status: msg.status, error: msg.error,
          durationMs: msg.durationMs, ttfbMs: msg.ttfbMs, responseHeaders: msg.responseHeaders,
          requestBody: msg.requestBody ?? exchange.requestBody, responseBody: msg.responseBody ?? exchange.responseBody,
          remoteAddress: msg.remoteAddress, timeouts: msg.timeouts ?? exchange.timeouts,
          state: msg.error ? 'error' : 'complete' };
        entry.bodyBytes += bytes(updated.requestBody) + bytes(updated.responseBody);
        entry.exchanges.set(msg.x, updated);
        break;
      }
      case 'body': {
        const exchange = entry.exchanges.get(msg.x);
        if (!exchange) return;
        const key = msg.which === 'request' ? 'requestBody' : 'responseBody';
        entry.bodyBytes += bytes(msg.body) - bytes(exchange[key]);
        entry.exchanges.set(msg.x, { ...exchange, [key]: msg.body });
        break;
      }
      case 'config': entry.config = msg; break;
      case 'stats': entry.dropped = msg.dropped; break;
      default: { const exhaustive: never = msg; return exhaustive; }
    }
    this.enforceLimits(entry);
    this.changed(entry);
  }

  private enforceLimits(entry: Entry): void {
    for (const [id, exchange] of entry.exchanges) {
      if (entry.bodyBytes <= this.limits.maxBodyBytes) break;
      let updated = exchange;
      for (const key of ['requestBody', 'responseBody'] as const) {
        const body = updated[key];
        if (entry.bodyBytes > this.limits.maxBodyBytes && body?.text != null) {
          entry.bodyBytes -= bytes(body);
          updated = { ...updated, [key]: { ...body, text: null, evicted: true } };
        }
      }
      if (updated !== exchange) entry.exchanges.set(id, updated);
    }
    while (entry.exchanges.size > this.limits.maxExchanges) {
      const oldest = entry.exchanges.entries().next().value;
      if (!oldest) break;
      entry.bodyBytes -= bytes(oldest[1].requestBody) + bytes(oldest[1].responseBody);
      entry.exchanges.delete(oldest[0]);
    }
  }
}
