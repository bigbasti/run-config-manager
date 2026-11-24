import type { ClientKind } from '../../../src/services/networkMonitoring/NetworkAgentMessage';
import type { DirectionFilter, NetworkFilter, StatusFilter } from './filter';
import { chip, muted } from './styles';

const DIRECTIONS: ReadonlyArray<[DirectionFilter, string]> = [['all', 'All'], ['inbound', 'Inbound'], ['outbound', 'Outbound']];
const STATUSES: ReadonlyArray<[StatusFilter, string]> = [
  ['all', 'All'], ['2xx', '2xx'], ['3xx', '3xx'], ['4xx', '4xx'], ['5xx', '5xx'], ['error', 'Errors'], ['pending', 'Pending'],
];

export function FilterBar({ filter, onChange, clients }: {
  filter: NetworkFilter; onChange: (f: NetworkFilter) => void; clients: readonly ClientKind[];
}) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
      <input placeholder="Filter: url, method, status, header…" value={filter.search}
        onChange={e => onChange({ ...filter, search: e.target.value })} style={{ width: 260 }} />
      <span style={{ display: 'flex', gap: 4 }}>
        {DIRECTIONS.map(([k, l]) => <button key={k} style={chip(filter.direction === k)} onClick={() => onChange({ ...filter, direction: k })}>{l}</button>)}
      </span>
      <span style={{ ...muted, fontSize: 12 }}>|</span>
      <span style={{ display: 'flex', gap: 4 }}>
        {STATUSES.map(([k, l]) => <button key={k} style={chip(filter.status === k)} onClick={() => onChange({ ...filter, status: k })}>{l}</button>)}
      </span>
      <select value={filter.client} style={{ width: 'auto' }}
        onChange={e => onChange({ ...filter, client: clients.find(c => c === e.target.value) ?? 'all' })}>
        <option value="all">All clients</option>
        {clients.map(c => <option key={c} value={c}>{c}</option>)}
      </select>
    </div>
  );
}
