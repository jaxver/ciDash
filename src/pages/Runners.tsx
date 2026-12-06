import { useState } from 'react';
import { type HostSample, type RunnersPayload, qs, useApi, useRange } from '../api';
import { SeriesChart } from '../charts';
import { Async, Card, RangePicker } from '../components';
import { fmtAgo, fmtBytes, fmtDur, fmtPct } from '../format';

const bar = (fraction: number | null, tone = '') => (
  <div className={`bar ${tone}`} title={fraction === null ? '' : `${(fraction * 100).toFixed(0)}%`}><i style={{ width: `${Math.min(100, Math.max(0, (fraction ?? 0) * 100))}%` }} /></div>
);

export default function Runners() {
  const [range] = useRange();
  const state = useApi<RunnersPayload>(`/api/runners${qs({ range })}`, 15_000);
  const [pick, setPick] = useState<{ host: string; target: string; name: string } | null>(null);
  const series = useApi<{ ts: string; cpu_pct: number | null; mem_bytes: number | null }[]>(
    pick ? `/api/hosts/${encodeURIComponent(pick.host)}/${encodeURIComponent(pick.target)}/series?range=24h` : null, 30_000);

  return (
    <>
      <div className="top"><div><h1>Runners</h1><div className="muted">GitHub state joined with host and container health · utilization over the selected window</div></div><RangePicker /></div>
      <Async state={state}>{(data) => {
        const sampleFor = (runner: string): HostSample | undefined => {
          const link = data.runner_map[runner];
          return link ? data.hosts.find((h) => h.host === link.host && h.target === link.target) : undefined;
        };
        const mapped = new Set(Object.values(data.runner_map).map((l) => `${l.host}/${l.target}`));
        const other = data.hosts.filter((h) => !mapped.has(`${h.host}/${h.target}`));
        const util = new Map(data.utilization.map((u) => [u.runner, u]));
        const names = [...new Set([...data.github.map((g) => g.name), ...data.utilization.map((u) => u.runner)])].sort();
        return (
          <>
            <Card title="Fleet" className="flush">
              <div className="scroll"><table>
                <thead><tr><th>Runner</th><th>GitHub</th><th>Labels</th><th>Host state</th><th className="num">CPU</th><th className="num">Memory</th><th className="num">Restarts</th><th>Utilization</th><th className="num">Jobs</th><th className="num">Median job</th><th className="num">Fail</th></tr></thead>
                <tbody>{names.map((name) => {
                  const gh = data.github.find((g) => g.name === name);
                  const host = sampleFor(name);
                  const u = util.get(name);
                  const link = data.runner_map[name];
                  const down = host && !['running', 'online'].includes(host.state);
                  const stale = host?.stale === true;
                  return (
                    <tr key={name} style={{ cursor: link ? 'pointer' : undefined }} onClick={() => link && setPick({ ...link, name })}>
                      <td><strong>{name}</strong></td>
                      <td>{gh ? <span className={`chip ${gh.status !== 'online' ? 'off' : gh.busy ? 'busy' : 'on'}`}>{gh.status !== 'online' ? 'offline' : gh.busy ? 'busy' : 'idle'}</span> : <span className="muted">not registered</span>}</td>
                      <td className="wrap">{(gh?.labels ?? []).filter((l) => l !== 'self-hosted').map((l) => <span className="tag" key={l}>{l}</span>)}</td>
                      <td>{host ? <span className={`chip ${down || stale ? 'off' : 'on'}`} title={stale ? 'sample is older than 3 collection intervals' : undefined}>{stale ? `stale (${fmtAgo(host.ts)})` : host.state}</span> : <span className="muted">no collector</span>}</td>
                      <td className="num">{host?.cpu_pct === null || host?.cpu_pct === undefined ? '–' : `${host.cpu_pct.toFixed(0)}%`}</td>
                      <td className="num">{host?.mem_bytes ? `${fmtBytes(host.mem_bytes)}${host.mem_limit ? ` / ${fmtBytes(host.mem_limit)}` : ''}` : '–'}</td>
                      <td className="num">{host?.restarts ?? '–'}</td>
                      <td style={{ minWidth: 130 }}><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{bar(u?.utilization ?? null)}<span className="muted">{fmtPct(u?.utilization, 0)}</span></div></td>
                      <td className="num">{u?.jobs ?? 0}</td><td className="num">{fmtDur(u?.median_exec_s)}</td><td className="num">{fmtPct(u?.failure_rate)}</td>
                    </tr>
                  );
                })}</tbody></table></div>
            </Card>

            {pick && (
              <Card title={`${pick.name}: last 24h`} right={<button className="btn" onClick={() => setPick(null)}>close</button>}>
                <Async state={series}>{(rows) => (
                  <div className="grid g2">
                    <div><div className="muted">CPU %</div><SeriesChart label="cpu" unit="%" data={rows.map((r) => ({ ts: r.ts, value: r.cpu_pct }))} /></div>
                    <div><div className="muted">Memory (MB)</div><SeriesChart label="mem" color="#3fb950" data={rows.map((r) => ({ ts: r.ts, value: r.mem_bytes === null ? null : Math.round(r.mem_bytes / 1e6) }))} /></div>
                  </div>
                )}</Async>
              </Card>
            )}

            <div className="grid g2">
              <Card title="Windows lanes">
                <div className="tiles">
                  {data.hosts.filter((h) => h.kind === 'windows').map((h) => {
                    const ex = h.extra ?? {};
                    const diskUsed = ex.disk_total ? 1 - ex.disk_free / ex.disk_total : null;
                    return (
                      <div className="tile" key={h.host}>
                        <div className="head"><span className="name">{h.host}</span><span className={`chip ${h.state === 'online' && !h.stale ? 'on' : 'off'}`}>{h.stale ? `stale (${fmtAgo(h.ts)})` : h.state}</span></div>
                        {h.state === 'unreachable' ? <div className="muted">{ex.error}</div> : (
                          <dl className="facts">
                            <dt>CPU</dt><dd>{h.cpu_pct?.toFixed(0)}%</dd>
                            <dt>Memory</dt><dd>{fmtBytes(h.mem_bytes)} / {fmtBytes(h.mem_limit)}</dd>
                            <dt>Disk free</dt><dd>{fmtBytes(ex.disk_free)} {bar(diskUsed, diskUsed !== null && diskUsed > 0.85 ? 'bad' : '')}</dd>
                            <dt>Runner.Worker</dt><dd>{ex.workers} <span className="muted">({ex.listeners} listener)</span></dd>
                            <dt>Uptime</dt><dd>{fmtDur(ex.uptime_s)}</dd>
                          </dl>
                        )}
                        <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>sampled {fmtAgo(h.ts)}</div>
                      </div>
                    );
                  })}
                  {!data.hosts.some((h) => h.kind === 'windows') && <div className="muted">No Windows collector configured.</div>}
                </div>
              </Card>
              <Card title="Queue wait by runner label" className="flush">
                <div className="scroll"><table><thead><tr><th>Labels</th><th className="num">Jobs</th><th className="num">Median</th><th className="num">Mean</th><th className="num">p90</th></tr></thead>
                  <tbody>{data.queue_by_label.map((r) => (
                    <tr key={r.labels}><td>{r.labels}</td><td className="num">{r.count}</td><td className="num">{fmtDur(r.median_s)}</td><td className="num">{fmtDur(r.mean_s)}</td><td className="num">{fmtDur(r.p90_s)}</td></tr>
                  ))}</tbody></table></div>
              </Card>
            </div>

            {other.filter((h) => h.kind === 'container').length > 0 && (
              <Card title="Other containers on monitored hosts" className="flush">
                <div className="scroll"><table><thead><tr><th>Host</th><th>Container</th><th>State</th><th className="num">CPU</th><th className="num">Memory</th><th className="num">Restarts</th></tr></thead>
                  <tbody>{other.filter((h) => h.kind === 'container').map((h) => (
                    <tr key={`${h.host}${h.target}`}><td>{h.host}</td><td>{h.target}</td><td>{h.state}</td>
                      <td className="num">{h.cpu_pct?.toFixed(1) ?? '–'}%</td><td className="num">{fmtBytes(h.mem_bytes)}</td><td className="num">{h.restarts ?? '–'}</td></tr>
                  ))}</tbody></table></div>
              </Card>
            )}
          </>
        );
      }}</Async>
    </>
  );
}
