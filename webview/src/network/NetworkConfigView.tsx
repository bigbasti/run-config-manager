import { useEffect, useState, type ReactNode } from 'react';
import type { NetworkMonitorSnapshot } from '../../../src/shared/networkTypes';
import { aggregateTimeouts, bootVersion, groupConfig, springDefaults, SECTION_TITLES, type ConfigRow, type SectionId } from './springDefaults';
import { muted, tableStyle, cell } from './styles';

const CONTEXT_WAIT_MS = 60_000;
const SECTIONS: readonly SectionId[] = ['server', 'client', 'feign', 'shutdown', 'other'];

export function NetworkConfigView({ snapshot }: { snapshot: NetworkMonitorSnapshot }) {
  const { hello, config } = snapshot;
  const [liveSince, setLiveSince] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { setLiveSince(snapshot.status === 'live' ? Date.now() : null); }, [snapshot.status]);
  useEffect(() => {
    if (liveSince == null || config?.springBootVersion != null) return;
    const id = setTimeout(() => tick(t => t + 1), CONTEXT_WAIT_MS);
    return () => clearTimeout(id);
  }, [liveSince, config]);

  // The agent emits an initial system-only config (properties: [], no boot version)
  // before the Spring context refreshes.
  const hasSpring = config != null && (config.springBootVersion != null || config.properties.length > 0);
  const waitedLong = liveSince != null && Date.now() - liveSince >= CONTEXT_WAIT_MS;
  const boot = bootVersion(config?.springBootVersion ?? hello?.springBootVersion ?? null);
  const defaults = springDefaults(boot.major, boot.minor);
  const groups = groupConfig(config?.properties ?? []);
  const observed = aggregateTimeouts(snapshot.exchanges);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, fontSize: 12 }}>
      {!hasSpring && (
        <div style={{ ...muted, fontStyle: 'italic' }}>
          {waitedLong ? 'Spring context not detected — only system settings are available' : 'Waiting for application context…'}
        </div>
      )}
      <Block title="Runtime">
        <table style={tableStyle}><tbody>
          {([
            ['Java version', hello?.javaVersion], ['Spring Boot version', config?.springBootVersion ?? hello?.springBootVersion],
            ['Agent version', hello?.agentVersion], ['PID', hello ? String(hello.pid) : null],
            ['Server port', config?.serverPort], ['Context path', config?.contextPath],
          ] as const).map(([k, v]) => (
            <tr key={k}><td style={{ ...cell, ...muted, width: 200 }}>{k}</td><td style={cell}>{v || '—'}</td></tr>
          ))}
        </tbody></table>
      </Block>
      {SECTIONS.map(s => (
        <Block key={s} title={SECTION_TITLES[s]}>
          {groups[s].length === 0 ? <div style={muted}>None matched.</div> : <PropTable rows={groups[s]} defaults={defaults} />}
        </Block>
      ))}
      <Block title="Proxy & JVM system settings">
        {!config || config.system.length === 0 ? <div style={muted}>No proxy or JVM network system properties / environment variables set.</div> : (
          <table style={tableStyle}><tbody>
            {config.system.map(r => <tr key={r.key}><td style={{ ...cell, fontFamily: 'var(--vscode-editor-font-family)', width: '45%' }}>{r.key}</td><td style={cell}>{r.value}</td></tr>)}
          </tbody></table>
        )}
      </Block>
      <Block title="Observed client timeouts">
        {observed.length === 0 ? <div style={muted}>No outbound calls with timeout information captured yet.</div> : (
          <table style={tableStyle}>
            <thead><tr>{['Client', 'Host', 'Connect', 'Read', 'Write', 'Call', 'Pool', 'Calls'].map(h => <th key={h} style={{ ...cell, ...muted }}>{h}</th>)}</tr></thead>
            <tbody>{observed.map((r, i) => (
              <tr key={i}>
                <td style={cell}>{r.client}</td><td style={cell}>{r.host}</td>
                {[r.connectMs, r.readMs, r.writeMs, r.callMs, r.connectionRequestMs].map((v, j) =>
                  <td key={j} style={cell}>{v == null ? '—' : v === 0 ? '0 (∞)' : `${v} ms`}</td>)}
                <td style={cell}>{r.count}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Block>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3 style={{ margin: '0 0 6px', fontSize: 13 }}>{title}</h3>{children}</section>;
}

function PropTable({ rows, defaults }: { rows: readonly ConfigRow[]; defaults: Readonly<Record<string, string>> }) {
  return (
    <table style={tableStyle}>
      <thead><tr>{['Key', 'Value', 'Source'].map(h => <th key={h} style={{ ...cell, ...muted }}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(r => {
        const def = defaults[r.key];
        return (
          <tr key={r.key}>
            <td style={{ ...cell, fontFamily: 'var(--vscode-editor-font-family)', width: '45%', wordBreak: 'break-all' }}>{r.key}</td>
            <td style={cell}>
              {r.value != null ? r.value : def != null
                ? <>{def} <span title="Key not set; documented Spring Boot default" style={{ ...muted, fontStyle: 'italic' }}>(Spring default)</span></>
                : <span style={muted}>not set</span>}
            </td>
            <td style={{ ...cell, ...muted }}>{r.source ?? ''}</td>
          </tr>
        );
      })}</tbody>
    </table>
  );
}
