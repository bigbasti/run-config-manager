import { useMemo, useState, type CSSProperties } from 'react';
import type { NetworkExchange } from '../../../src/shared/networkTypes';
import { getVsCodeApi } from '../vscodeApi';
import { waterfall, type SortKey, type SortSpec } from './filter';
import { formatBytes, formatClock, splitUrl } from './format';
import { cell, errorColor, muted } from './styles';

const vscode = getVsCodeApi();
const COLUMNS: ReadonlyArray<[SortKey | 'waterfall', string, number | undefined]> = [
  ['direction', '', 28], ['method', 'Method', 70], ['status', 'Status', 64], ['host', 'Host', 140], ['path', 'Path', undefined],
  ['client', 'Client', 120], ['duration', 'Duration', 80], ['size', 'Size', 70], ['start', 'Start', 96], ['waterfall', 'Waterfall', 160],
];

interface Menu { readonly x: number; readonly y: number; readonly ex: NetworkExchange }

export function RequestTable({ rows, sort, onSort, selected, onSelect }: {
  rows: readonly NetworkExchange[]; sort: SortSpec; onSort: (s: SortSpec) => void;
  selected: string | null; onSelect: (id: string) => void;
}) {
  const [hover, setHover] = useState<NetworkExchange | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const bars = useMemo(() => waterfall(rows), [rows]);
  const inboundIds = useMemo(() => new Set(rows.filter(r => r.direction === 'inbound').map(r => r.id)), [rows]);
  const related = (ex: NetworkExchange) => hover != null && hover.id !== ex.id
    && (ex.id === hover.parentId || ex.parentId === hover.id);

  return (
    <div onClick={() => setMenu(null)}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, tableLayout: 'fixed' }}>
        <thead style={{ position: 'sticky', top: 0, background: 'var(--vscode-editorWidget-background)' }}>
          <tr>{COLUMNS.map(([k, label, w]) => (
            <th key={k} style={{ ...cell, ...muted, width: w, cursor: k === 'waterfall' ? 'default' : 'pointer', whiteSpace: 'nowrap' }}
              onClick={() => { if (k !== 'waterfall') onSort({ key: k, dir: sort.key === k && sort.dir === 'asc' ? 'desc' : 'asc' }); }}>
              {label}{sort.key === k ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
            </th>
          ))}</tr>
        </thead>
        <tbody>{rows.map(ex => {
          const { host, path } = splitUrl(ex.url);
          const isErr = ex.error != null || (ex.status ?? 0) >= 400;
          const child = ex.parentId != null && inboundIds.has(ex.parentId);
          const bar = bars.get(ex.id);
          const bg = selected === ex.id ? 'var(--vscode-list-activeSelectionBackground)'
            : related(ex) ? 'var(--vscode-list-inactiveSelectionBackground)'
              : hover?.id === ex.id ? 'var(--vscode-list-hoverBackground)' : undefined;
          const row: CSSProperties = { background: bg, cursor: 'pointer',
            color: selected === ex.id ? 'var(--vscode-list-activeSelectionForeground)' : undefined };
          const td: CSSProperties = { ...cell, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
          return (
            <tr key={ex.id} style={row} onClick={() => onSelect(ex.id)}
              onMouseEnter={() => setHover(ex)} onMouseLeave={() => setHover(null)}
              onContextMenu={e => { e.preventDefault(); onSelect(ex.id); setMenu({ x: e.clientX, y: e.clientY, ex }); }}>
              <td style={td} title={ex.direction}>{ex.direction === 'inbound' ? '↓' : '↑'}</td>
              <td style={td}>{ex.method}</td>
              <td style={{ ...td, color: isErr ? errorColor : ex.state === 'pending' ? 'var(--vscode-descriptionForeground)' : undefined }}
                title={ex.error ?? undefined}>{ex.status ?? (ex.state === 'pending' ? 'pending' : 'ERR')}</td>
              <td style={td} title={host}>{host}</td>
              <td style={{ ...td, paddingLeft: child ? 22 : 8 }} title={ex.url}>{child && <span style={muted}>└ </span>}{path}</td>
              <td style={td}>{ex.client}</td>
              <td style={{ ...td, textAlign: 'right' }}>{ex.durationMs == null ? '—' : ex.durationMs.toFixed(1)}</td>
              <td style={{ ...td, textAlign: 'right' }}>{ex.responseBody ? formatBytes(ex.responseBody.size) : '—'}</td>
              <td style={td}>{formatClock(ex.startTime)}</td>
              <td style={td}>
                {bar && <div style={{ position: 'relative', height: 8 }}>
                  <div style={{ position: 'absolute', left: `${bar.offsetPct}%`, width: `max(${bar.widthPct}%, 2px)`, height: '100%',
                    background: isErr ? errorColor : ex.direction === 'inbound' ? 'var(--vscode-charts-blue, #4080ff)' : 'var(--vscode-charts-green, #16825d)' }} />
                </div>}
              </td>
            </tr>
          );
        })}</tbody>
      </table>
      {menu && <RowMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function RowMenu({ menu, onClose }: { menu: Menu; onClose: () => void }) {
  const items: ReadonlyArray<[string, () => void, boolean]> = [
    ['Copy as cURL', () => vscode.postMessage({ cmd: 'net.copyCurl', exchangeId: menu.ex.id }), true],
    ['Copy URL', () => vscode.postMessage({ cmd: 'net.copyText', text: menu.ex.url }), true],
    // List rows carry no body text, so the extension copies it from the full store.
    ['Copy response body', () => vscode.postMessage({ cmd: 'net.copyBody', exchangeId: menu.ex.id, which: 'response' }),
      menu.ex.responseBody?.text != null || menu.ex.responseBody?.textOmitted === true],
  ];
  return (
    <div style={{ position: 'fixed', left: menu.x, top: menu.y, zIndex: 1000, minWidth: 180, padding: 4,
      background: 'var(--vscode-menu-background, var(--vscode-editorWidget-background))', color: 'var(--vscode-menu-foreground)',
      border: '1px solid var(--vscode-menu-border, var(--vscode-editorWidget-border, #444))', boxShadow: '0 2px 8px rgba(0,0,0,0.36)' }}>
      {items.map(([label, run, enabled]) => (
        <div key={label} onClick={e => { e.stopPropagation(); if (enabled) { run(); onClose(); } }}
          style={{ padding: '4px 12px', cursor: enabled ? 'pointer' : 'default', opacity: enabled ? 1 : 0.5 }}
          onMouseEnter={e => { if (enabled) e.currentTarget.style.background = 'var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground))'; }}
          onMouseLeave={e => { e.currentTarget.style.background = ''; }}>{label}</div>
      ))}
    </div>
  );
}
