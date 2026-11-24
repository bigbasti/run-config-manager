import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { NetworkExchange, NetworkMonitorSnapshot } from '../../../src/shared/networkTypes';
import { getVsCodeApi } from '../vscodeApi';
import { EMPTY_FILTER, clientOptions, filterExchanges, sortExchanges, type NetworkFilter, type SortSpec } from './filter';
import { ExchangeDetail } from './ExchangeDetail';
import { bodyRevision, isDetailLoading, needsFullExchange, withFetchedBodies, type FetchedExchange } from './exchangeFetch';
import { NetworkConfigView } from './NetworkConfigView';
import { RequestTable } from './RequestTable';
import { FilterBar } from './FilterBar';
import { border, muted, tabButton } from './styles';

const vscode = getVsCodeApi();
type TopTab = 'requests' | 'config';

const STATUS_PILL: Record<NetworkMonitorSnapshot['status'], [string, string]> = {
  connecting: ['Waiting for agent…', 'var(--vscode-charts-yellow, #cca700)'],
  live: ['Live', 'var(--vscode-charts-green, #16825d)'],
  lost: ['Agent disconnected', 'var(--vscode-errorForeground, #f44747)'],
  stopped: ['Stopped', 'var(--vscode-descriptionForeground, #888)'],
};

export function NetworkMonitorView({ configId, configName }: { configId: string; configName: string }) {
  const [latest, setLatest] = useState<NetworkMonitorSnapshot | null>(null);
  const [shown, setShown] = useState<NetworkMonitorSnapshot | null>(null);
  const [paused, setPaused] = useState(false);
  const [tab, setTab] = useState<TopTab>('requests');
  const [filter, setFilter] = useState<NetworkFilter>(EMPTY_FILTER);
  const [sort, setSort] = useState<SortSpec>({ key: 'start', dir: 'asc' });
  const [selected, setSelected] = useState<string | null>(null);
  const [split, setSplit] = useState(50);
  const [fetched, setFetched] = useState<FetchedExchange | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      const m = e.data;
      if (m?.configId !== configId && m?.snapshot?.configId !== configId) return;
      if (m.cmd === 'net.snapshot') setLatest(m.snapshot);
      // The echoed revision ties each reply to the request that asked for it, so a late reply for an
      // older revision never passes for the current one.
      else if (m.cmd === 'net.exchange' && typeof m.exchangeId === 'string' && typeof m.revision === 'string') {
        setFetched({ id: m.exchangeId, revision: m.revision, exchange: m.exchange ?? null });
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [configId]);
  // Pause freezes rendering only; the extension keeps recording.
  useEffect(() => { if (!paused) setShown(latest); }, [latest, paused]);

  const all = useMemo(() => shown?.exchanges ?? [], [shown]);
  const visible = useMemo(() => sortExchanges(filterExchanges(all, filter), sort), [all, filter, sort]);
  const clients = useMemo(() => clientOptions(all), [all]);
  const errors = useMemo(() => all.filter(ex => ex.error != null || (ex.status ?? 0) >= 400).length, [all]);
  const pausedNew = paused && latest && shown ? Math.max(0, latest.totalSeen - shown.totalSeen) : 0;
  const selectedEx: NetworkExchange | undefined = selected ? all.find(ex => ex.id === selected) : undefined;
  const selectedRevision = selectedEx ? bodyRevision(selectedEx) : null;
  const wantsBodies = selectedEx ? needsFullExchange(selectedEx) : false;

  // Re-fetch when the selection changes or its end/body lands (the revision changes).
  useEffect(() => {
    if (!selected || !selectedRevision || !wantsBodies) return;
    vscode.postMessage({ cmd: 'net.getExchange', exchangeId: selected, revision: selectedRevision });
  }, [selected, selectedRevision, wantsBodies]);
  const detailEx = selectedEx ? withFetchedBodies(selectedEx, fetched) : undefined;
  const detailLoading = selectedEx ? isDetailLoading(selectedEx, fetched) : false;

  const onKey = useCallback((e: KeyboardEvent) => {
    if (tab !== 'requests' || (e.target instanceof HTMLInputElement) || (e.target instanceof HTMLSelectElement)) return;
    if (e.key === 'Escape') { setSelected(null); return; }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || visible.length === 0) return;
    e.preventDefault();
    const idx = visible.findIndex(ex => ex.id === selected);
    const next = idx < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, idx + (e.key === 'ArrowDown' ? 1 : -1)));
    setSelected(visible[next]?.id ?? null);
  }, [tab, visible, selected]);

  const startDrag = (e: MouseEvent) => {
    e.preventDefault();
    const move = (ev: globalThis.MouseEvent) => {
      const box = containerRef.current?.getBoundingClientRect();
      if (box && box.width > 0) setSplit(Math.min(85, Math.max(15, ((ev.clientX - box.left) / box.width) * 100)));
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const [pillText, pillColor] = STATUS_PILL[shown?.status ?? 'connecting'];
  const dropped = shown?.dropped ?? 0;
  return (
    <div tabIndex={0} onKeyDown={onKey} style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 32px)', outline: 'none', fontFamily: 'var(--vscode-font-family)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>{configName}</h2>
        <span style={{ fontSize: 11, padding: '1px 8px', borderRadius: 10, border: `1px solid ${pillColor}`, color: pillColor }}>{pillText}</span>
        <span style={{ ...muted, fontSize: 12 }}>
          {all.length} total · {visible.length} shown · <span style={errors ? { color: 'var(--vscode-errorForeground)' } : undefined}>{errors} errors</span>
          {dropped > 0 && <span title="events dropped by the agent because the extension could not keep up"> · {dropped} dropped</span>}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className={paused ? '' : 'secondary'} title="Freeze the list; new traffic is still recorded" onClick={() => setPaused(p => !p)}>
            {paused ? `Paused (${pausedNew} new)` : 'Pause'}
          </button>
          <button className="secondary" onClick={() => { setSelected(null); vscode.postMessage({ cmd: 'net.clear' }); }}>Clear</button>
          <button className="secondary" onClick={() => vscode.postMessage({ cmd: 'net.exportHar' })}>Export HAR</button>
        </div>
      </div>
      <div style={{ display: 'flex', borderBottom: border, marginBottom: 8 }}>
        <button style={tabButton(tab === 'requests')} onClick={() => setTab('requests')}>Requests</button>
        <button style={tabButton(tab === 'config')} onClick={() => setTab('config')}>Network config</button>
      </div>
      {tab === 'config' ? (
        <div style={{ overflow: 'auto', flex: 1 }}>{shown ? <NetworkConfigView snapshot={shown} /> : <div style={muted}>Waiting for agent…</div>}</div>
      ) : (
        <>
          <FilterBar filter={filter} onChange={setFilter} clients={clients} />
          <div ref={containerRef} style={{ display: 'flex', flex: 1, minHeight: 0, border }}>
            <div style={{ width: selectedEx ? `${split}%` : '100%', overflow: 'auto', minWidth: 0 }}>
              {all.length === 0
                ? <div style={{ ...muted, padding: 16 }}>No HTTP traffic yet. Requests your app serves and calls it makes will appear here.</div>
                : visible.length === 0
                  ? <div style={{ ...muted, padding: 16 }}>No requests match the current filter.</div>
                  : <RequestTable rows={visible} sort={sort} onSort={setSort} selected={selected} onSelect={setSelected} />}
            </div>
            {selectedEx && (
              <>
                <div onMouseDown={startDrag} title="Drag to resize" style={{ width: 4, cursor: 'col-resize', background: 'var(--vscode-editorWidget-border, #444)' }} />
                <div style={{ width: `${100 - split}%`, minWidth: 0 }}>
                  <ExchangeDetail key={selectedEx.id} exchange={detailEx ?? selectedEx} loading={detailLoading} onSelect={setSelected} onClose={() => setSelected(null)} />
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
