import { useSearchParams } from 'react-router-dom';
import { type Health, type Run, qs, useApi } from '../api';
import { Async, Card } from '../components';
import { RunList } from '../RunList';

const PAGE = 25;
const STATUSES = ['', 'in_progress', 'queued', 'completed'];
const CONCLUSIONS = ['', 'success', 'failure', 'cancelled', 'skipped'];

export default function Runs({ health }: { health: Health | null }) {
  const [params, setParams] = useSearchParams();
  const get = (key: string) => params.get(key) ?? '';
  const set = (key: string, value: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value) next.set(key, value); else next.delete(key);
    next.delete('offset');
    return next;
  });
  const offset = Number(get('offset')) || 0;
  const filters = useApi<{ workflows: string[]; branches: string[]; events: string[] }>('/api/filters');
  const query = qs({
    workflow: get('workflow'), status: get('status'), conclusion: get('conclusion'), branch: get('branch'),
    pr: get('pr'), event: get('event'), range: get('range'), limit: PAGE, offset,
  });
  const runs = useApi<{ total: number; items: Run[] }>(`/api/runs${query}`, 15_000);
  const page = (next: number) => setParams((prev) => { const p = new URLSearchParams(prev); p.set('offset', String(next)); return p; });

  const select = (key: string, options: string[], label: string) => (
    <select value={get(key)} onChange={(e) => set(key, e.target.value)} aria-label={label}>
      <option value="">{label}: all</option>
      {options.filter(Boolean).map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );

  return (
    <>
      <div className="top"><div><h1>Workflow runs</h1><div className="muted">{runs.data ? `${runs.data.total.toLocaleString()} runs` : 'Loading…'} · stored history, newest first</div></div></div>
      <div className="filters">
        {select('workflow', filters.data?.workflows ?? [], 'Workflow')}
        {select('status', STATUSES, 'Status')}
        {select('conclusion', CONCLUSIONS, 'Result')}
        {select('branch', filters.data?.branches ?? [], 'Branch')}
        {select('event', filters.data?.events ?? [], 'Event')}
        <input type="search" placeholder="PR number" value={get('pr')} onChange={(e) => set('pr', e.target.value.replace(/\D/g, ''))} style={{ width: 110 }} />
        {select('range', ['24h', '7d', '14d', '30d', '90d'], 'Window')}
      </div>
      <Card className="flush">
        <Async state={runs}>{(d) => (
          <>
            <RunList runs={d.items} repo={health?.repo} />
            <div className="pager">
              <button className="btn" disabled={offset === 0} onClick={() => page(Math.max(0, offset - PAGE))}>Previous</button>
              <span className="muted">{d.total ? `${offset + 1}–${Math.min(offset + PAGE, d.total)} of ${d.total.toLocaleString()}` : '0'}</span>
              <button className="btn" disabled={offset + PAGE >= d.total} onClick={() => page(offset + PAGE)}>Next</button>
            </div>
          </>
        )}</Async>
      </Card>
    </>
  );
}
