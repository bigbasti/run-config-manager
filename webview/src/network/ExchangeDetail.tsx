import { useState, type ReactNode } from 'react';
import type { ExchangeBody, NetworkExchange } from '../../../src/shared/networkTypes';
import type { NetTimeouts } from '../../../src/services/networkMonitoring/NetworkAgentMessage';
import { getVsCodeApi } from '../vscodeApi';
import { formatBytes, formatClock, formatMs, statusText } from './format';
import { bodyBanner, bodyKind, parseForm, parseQuery, prettyBody, timeoutHint, type Param } from './payload';
import { muted, tableStyle, tabButton, cell, errorColor } from './styles';

type DetailTab = 'headers' | 'payload' | 'response' | 'timing' | 'timeouts';
const TABS: ReadonlyArray<[DetailTab, string]> = [
  ['headers', 'Headers'], ['payload', 'Payload'], ['response', 'Response'], ['timing', 'Timing'], ['timeouts', 'Timeouts'],
];
const vscode = getVsCodeApi();

export function ExchangeDetail({ exchange, loading, onSelect, onClose }: {
  exchange: NetworkExchange; loading: boolean; onSelect: (id: string) => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>('headers');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, borderBottom: '1px solid var(--vscode-editorWidget-border, #444)' }}>
        <button title="Close (Esc)" onClick={onClose} style={{ ...tabButton(false), padding: '4px 8px' }}>✕</button>
        {TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} style={tabButton(tab === k)}>{l}</button>)}
        <button className="secondary" style={{ marginLeft: 'auto', padding: '2px 8px' }}
          onClick={() => vscode.postMessage({ cmd: 'net.copyCurl', exchangeId: exchange.id })}>Copy as cURL</button>
      </div>
      <div style={{ overflow: 'auto', padding: '8px 4px', flex: 1 }}>
        {tab === 'headers' && <HeadersTab ex={exchange} onSelect={onSelect} />}
        {tab === 'payload' && <PayloadTab ex={exchange} loading={loading} />}
        {tab === 'response' && <BodyViewer ex={exchange} which="response" loading={loading} />}
        {tab === 'timing' && <TimingTab ex={exchange} />}
        {tab === 'timeouts' && <TimeoutsTab ex={exchange} />}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section style={{ marginBottom: 12 }}><h4 style={{ margin: '4px 0 6px' }}>{title}</h4>{children}</section>;
}

function KV({ rows }: { rows: ReadonlyArray<[string, ReactNode]> }) {
  return (
    <table style={tableStyle}><tbody>
      {rows.map(([k, v], i) => <tr key={i}><td style={{ ...cell, ...muted, width: 160, whiteSpace: 'nowrap' }}>{k}</td><td style={{ ...cell, wordBreak: 'break-all' }}>{v}</td></tr>)}
    </tbody></table>
  );
}

function HeaderTable({ headers }: { headers: readonly (readonly [string, string])[] }) {
  if (headers.length === 0) return <div style={muted}>None</div>;
  return <KV rows={headers.map(([k, v]) => [k, <>{v}{v === '***' && <MaskedBadge />}</>])} />;
}

function MaskedBadge() {
  return <span title="Value masked by the agent (runConfigManager.networkMonitor.maskSensitiveData)" style={{
    marginLeft: 6, fontSize: 10, padding: '0 4px', borderRadius: 3,
    background: 'var(--vscode-badge-background)', color: 'var(--vscode-badge-foreground)' }}>Masked</span>;
}

function HeadersTab({ ex, onSelect }: { ex: NetworkExchange; onSelect: (id: string) => void }) {
  const status = ex.status == null ? (ex.state === 'pending' ? 'pending' : '—') : `${ex.status} ${statusText(ex.status)}`.trim();
  return (
    <>
      <Section title="General">
        <KV rows={[
          ['URL', ex.url], ['Method', ex.method],
          ['Status', <span style={ex.error || (ex.status ?? 0) >= 400 ? { color: errorColor } : undefined}>{status}</span>],
          ['Direction', ex.direction], ['Client', ex.client], ['Thread', ex.thread],
          ['Remote address', ex.remoteAddress ?? '—'],
          ...(ex.parentId ? [['Parent', <a href="#" onClick={e => { e.preventDefault(); onSelect(ex.parentId ?? ''); }}>{ex.parentId}</a>] as [string, ReactNode]] : []),
          ...(ex.error ? [['Error', <span style={{ color: errorColor }}>{ex.error}</span>] as [string, ReactNode]] : []),
        ]} />
      </Section>
      <Section title={`Request headers (${ex.requestHeaders.length})`}><HeaderTable headers={ex.requestHeaders} /></Section>
      <Section title={`Response headers (${ex.responseHeaders.length})`}><HeaderTable headers={ex.responseHeaders} /></Section>
    </>
  );
}

function ParamTable({ params }: { params: readonly Param[] }) {
  return <KV rows={params.map(p => [p.name, <>{p.value}{p.value === '***' && <MaskedBadge />}</>])} />;
}

function PayloadTab({ ex, loading }: { ex: NetworkExchange; loading: boolean }) {
  const query = parseQuery(ex.url);
  const body = ex.requestBody;
  const form = body?.text != null && bodyKind(body.contentType) === 'form' ? parseForm(body.text) : [];
  return (
    <>
      {query.length > 0 && <Section title={`Query string parameters (${query.length})`}><ParamTable params={query} /></Section>}
      {form.length > 0 && <Section title={`Form data (${form.length})`}><ParamTable params={form} /></Section>}
      <Section title="Request body"><BodyViewer ex={ex} which="request" loading={loading} /></Section>
    </>
  );
}

function BodyViewer({ ex, which, loading }: { ex: NetworkExchange; which: 'request' | 'response'; loading: boolean }) {
  const [wrap, setWrap] = useState(true);
  const body: ExchangeBody | null = which === 'request' ? ex.requestBody : ex.responseBody;
  if (!body) return <div style={muted}>{ex.state === 'pending' ? 'Waiting for the exchange to complete…' : 'No body.'}</div>;
  // Still the stripped list copy: either the fetch is in flight or the exchange has since been cleared/evicted.
  if (body.textOmitted) return <div style={muted}>{loading ? 'Loading body…' : 'Body is no longer available.'}</div>;
  const banner = bodyBanner(body, formatBytes);
  const text = body.text == null ? null : prettyBody(body.text, body.contentType);
  return (
    <div>
      {banner && <div style={{ padding: '4px 8px', marginBottom: 6, borderLeft: '3px solid var(--vscode-editorWarning-foreground, #cca700)',
        background: 'var(--vscode-inputValidation-warningBackground, rgba(204,167,0,0.1))' }}>{banner}</div>}
      {text != null && (
        <>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <span style={muted}>{body.contentType ?? 'unknown type'} · {formatBytes(body.size)}</span>
            <label style={{ display: 'flex', gap: 4, alignItems: 'center', marginLeft: 'auto', fontSize: 12 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={wrap} onChange={e => setWrap(e.target.checked)} />Wrap
            </label>
            <button className="secondary" style={{ padding: '2px 8px' }} onClick={() => vscode.postMessage({ cmd: 'net.copyText', text })}>Copy</button>
            <button className="secondary" style={{ padding: '2px 8px' }} onClick={() => vscode.postMessage({ cmd: 'net.openInEditor', exchangeId: ex.id, which })}>Open in editor</button>
          </div>
          <pre style={{ margin: 0, padding: 8, fontFamily: 'var(--vscode-editor-font-family, monospace)', fontSize: 12,
            background: 'var(--vscode-textCodeBlock-background)', whiteSpace: wrap ? 'pre-wrap' : 'pre', wordBreak: wrap ? 'break-all' : 'normal',
            overflow: 'auto' }}>{text}</pre>
        </>
      )}
    </div>
  );
}

function TimingTab({ ex }: { ex: NetworkExchange }) {
  const total = ex.durationMs ?? 0;
  const ttfbPct = total > 0 && ex.ttfbMs != null ? Math.min(100, (ex.ttfbMs / total) * 100) : 0;
  return (
    <>
      <KV rows={[
        ['Started at', `${formatClock(ex.startTime)} (${new Date(ex.startTime).toISOString()})`],
        ['Time to first byte', formatMs(ex.ttfbMs)], ['Total duration', formatMs(ex.durationMs)],
      ]} />
      {total > 0 && (
        <div title="Waiting (TTFB) · Content download" style={{ display: 'flex', height: 12, marginTop: 10, borderRadius: 2, overflow: 'hidden' }}>
          <div style={{ width: `${ttfbPct}%`, background: 'var(--vscode-charts-green, #16825d)' }} />
          <div style={{ flex: 1, background: 'var(--vscode-charts-blue, #4080ff)' }} />
        </div>
      )}
      {ex.error && <p style={{ color: errorColor, wordBreak: 'break-all' }}>{ex.error}</p>}
    </>
  );
}

const TIMEOUT_LABELS: ReadonlyArray<[keyof NetTimeouts, string]> = [
  ['connectMs', 'Connect timeout'], ['readMs', 'Read/response timeout'], ['writeMs', 'Write timeout'],
  ['callMs', 'Call timeout'], ['connectionRequestMs', 'Connection-request (pool) timeout'],
];

function TimeoutsTab({ ex }: { ex: NetworkExchange }) {
  if (ex.direction === 'inbound') return <div style={muted}>Timeouts are captured for outbound client calls only. See the Network config tab for server timeouts.</div>;
  const hint = timeoutHint(ex.error);
  const fmt = (v: number | null | undefined) => v == null ? 'not set / unknown' : v === 0 ? '0 (infinite)' : `${v} ms`;
  return (
    <table style={tableStyle}><tbody>
      {TIMEOUT_LABELS.map(([k, label]) => (
        <tr key={k} style={hint === k ? { background: 'var(--vscode-inputValidation-errorBackground, rgba(244,71,71,0.15))' } : undefined}>
          <td style={{ ...cell, ...muted, width: 240 }}>{label}{hint === k && <span style={{ color: errorColor }}> ← likely fired</span>}</td>
          <td style={cell}>{fmt(ex.timeouts?.[k])}</td>
        </tr>
      ))}
    </tbody></table>
  );
}
