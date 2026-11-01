import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { type Compare as Row, qs, useApi } from '../api';
import { Async, Card } from '../components';
import { fmtDur, fmtHours, fmtPct } from '../format';

const DAY = 86_400_000;
const SPANS = [3, 7, 14, 30];

/** Before/after: the last N days against the N days before them, by workflow median run time. */
export default function Compare() {
  const [days, setDays] = useState(7);
  const windows = useMemo(() => {
    const now = Date.now();
    const iso = (t: number) => new Date(t).toISOString();
    return { aFrom: iso(now - 2 * days * DAY), aTo: iso(now - days * DAY), bFrom: iso(now - days * DAY), bTo: iso(now + 1000) };
  }, [days]);
  const state = useApi<Row[]>(`/api/compare${qs(windows)}`);

  return (
    <>
      <div className="top">
        <div><h1>Is CI getting faster?</h1><div className="muted">Last {days} days vs the {days} days before · negative change = faster</div></div>
        <div className="seg">{SPANS.map((d) => <button key={d} className={d === days ? 'on' : ''} onClick={() => setDays(d)}>{d}d</button>)}</div>
      </div>
      <Card className="flush">
        <Async state={state}>{(rows) => (
          <div className="scroll"><table>
            <thead><tr><th>Workflow</th><th className="num">Runs before → after</th><th className="num">Median before</th><th className="num">Median after</th><th className="num">Change</th><th className="num">Total time before → after</th><th className="num">Failure before → after</th></tr></thead>
            <tbody>{rows.map((r) => {
              const d = r.delta_median_s;
              return (
                <tr key={r.workflow}>
                  <td><Link to={`/workflows/${encodeURIComponent(r.workflow)}`}>{r.workflow}</Link></td>
                  <td className="num">{r.before?.runs ?? 0} → {r.after?.runs ?? 0}</td>
                  <td className="num">{fmtDur(r.before?.median_s)}</td><td className="num">{fmtDur(r.after?.median_s)}</td>
                  <td className={`num ${d === null ? 'muted' : d < -5 ? 'ok' : d > 5 ? 'bad' : ''}`}>{d === null ? 'n/a' : `${d > 0 ? '+' : ''}${fmtDur(Math.abs(d))}${d < 0 ? ' faster' : d > 0 ? ' slower' : ''}`}</td>
                  <td className="num">{fmtHours(r.before?.total_s ?? 0)} → {fmtHours(r.after?.total_s ?? 0)}</td>
                  <td className="num">{fmtPct(r.before?.failure_rate)} → {fmtPct(r.after?.failure_rate)}</td>
                </tr>
              );
            })}</tbody></table></div>
        )}</Async>
      </Card>
    </>
  );
}
