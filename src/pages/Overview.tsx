import { Link } from 'react-router-dom';
import { type Health, type Overview as OverviewData, type PrRow, type PrWorkflowRow, type Retry, type TrendPoint, type WorkflowRow, qs, useApi, useRange } from '../api';
import { ComputeTrend, DurationTrend, FailureTrend } from '../charts';
import { Async, Card, Kpi, RangePicker } from '../components';
import { fmtDur, fmtHours, fmtPct } from '../format';

export default function Overview({ health }: { health: Health | null }) {
  const [range] = useRange();
  const q = qs({ range });
  const overview = useApi<OverviewData>(`/api/overview${q}`, 60_000);
  const workflows = useApi<WorkflowRow[]>(`/api/workflows${q}`, 60_000);
  const trend = useApi<TrendPoint[]>(`/api/trend${q}`, 60_000);
  const prs = useApi<{ per_workflow: PrWorkflowRow[]; per_pr: PrRow[] }>(`/api/prs${q}`, 60_000);
  const retries = useApi<Retry[]>(`/api/retries${q}`, 60_000);
  const repo = health?.repo ?? '';

  return (
    <>
      <div className="top"><div><h1>Overview</h1><div className="muted">Completed runs, skipped runs excluded from timings</div></div><RangePicker /></div>
      {health && health.counts.runs_awaiting_jobs > 0 && (
        <div className="banner">Backfilling job and step detail: {health.counts.runs_awaiting_jobs} runs still queued for fetch. Run-level numbers are complete; job, queue and step numbers fill in as this drains.</div>
      )}
      <Async state={overview}>{(o) => (
        <div className="kpis">
          <Kpi label="Runs" value={o.runs.toLocaleString()} hint={`${o.skipped_runs.toLocaleString()} skipped`} />
          <Kpi label="Median run time" value={fmtDur(o.duration.median_s)} hint={`mean ${fmtDur(o.duration.mean_s)} · p90 ${fmtDur(o.duration.p90_s)}`} />
          <Kpi label="Failure rate" value={fmtPct(o.failure_rate, 1)} tone={o.failure_rate !== null && o.failure_rate > 0.2 ? 'bad' : undefined} hint="failure / (success + failure)" />
          <Kpi label="Compute time" value={fmtHours(o.compute_s)} hint={`${o.jobs.toLocaleString()} jobs`} />
          <Kpi label="Job queue wait" value={fmtDur(o.queue.median_s)} hint={`mean ${fmtDur(o.queue.mean_s)} · p90 ${fmtDur(o.queue.p90_s)}`} />
          <Kpi label="Runs per PR" value={o.avg_runs_per_pr === null ? '–' : o.avg_runs_per_pr.toFixed(1)} hint={`${o.distinct_prs} PRs · all workflows combined`} />
        </div>
      )}</Async>

      <div className="grid g2">
        <Card title="Run duration per day"><Async state={trend}>{(d) => <DurationTrend data={d} />}</Async></Card>
        <Card title="Compute and queue wait per day"><Async state={trend}>{(d) => <ComputeTrend data={d} />}</Async></Card>
        <Card title="Failure rate per day"><Async state={trend}>{(d) => <FailureTrend data={d} />}</Async></Card>
        <Card title="Runs per PR by workflow" right={<span className="muted">avg / max</span>}>
          <Async state={prs}>{(p) => (
            <div className="scroll"><table><thead><tr><th>Workflow</th><th className="num">Runs</th><th className="num">PRs</th><th className="num">Avg/PR</th><th className="num">Max/PR</th></tr></thead>
              <tbody>{p.per_workflow.map((r) => (
                <tr key={r.workflow}><td><Link to={`/workflows/${encodeURIComponent(r.workflow)}${qs({ range })}`}>{r.workflow}</Link></td>
                  <td className="num">{r.runs}</td><td className="num">{r.distinct_prs}</td><td className="num">{r.avg_runs_per_pr.toFixed(1)}</td><td className="num">{r.max_runs_per_pr}</td></tr>
              ))}</tbody></table></div>
          )}</Async>
        </Card>
      </div>

      <Card title="Workflows by consumed wall time" className="flush">
        <Async state={workflows}>{(rows) => (
          <div className="scroll"><table>
            <thead><tr><th>Workflow</th><th className="num">Runs</th><th className="num">Fail</th><th className="num">Skipped</th><th className="num">Median</th><th className="num">Mean</th><th className="num">p90</th><th className="num">Total</th><th className="num">Compute</th><th className="num">Avg queue</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.workflow}>
                <td><Link to={`/workflows/${encodeURIComponent(r.workflow)}${qs({ range })}`}>{r.workflow}</Link></td>
                <td className="num">{r.count}</td>
                <td className={`num ${r.failure_rate && r.failure_rate > 0.2 ? 'bad' : ''}`}>{r.failure} ({fmtPct(r.failure_rate)})</td>
                <td className="num muted">{r.skipped}</td>
                <td className="num">{fmtDur(r.median_s)}</td><td className="num">{fmtDur(r.mean_s)}</td><td className="num">{fmtDur(r.p90_s)}</td>
                <td className="num">{fmtHours(r.total_s)}</td><td className="num">{fmtHours(r.compute_s)}</td><td className="num">{fmtDur(r.avg_queue_s)}</td>
              </tr>
            ))}</tbody></table></div>
        )}</Async>
      </Card>

      <div className="grid g2">
        <Card title="Heaviest PRs (compute)">
          <Async state={prs}>{(p) => (
            <div className="scroll"><table><thead><tr><th>PR</th><th className="num">Runs</th><th className="num">Failures</th><th className="num">Compute</th><th className="num">Wall</th></tr></thead>
              <tbody>{p.per_pr.slice(0, 10).map((r) => (
                <tr key={r.pr}><td><a href={`https://github.com/${repo}/pull/${r.pr}`} target="_blank" rel="noreferrer">#{r.pr}</a> · <Link to={`/runs${qs({ pr: r.pr })}`}>runs</Link></td>
                  <td className="num">{r.runs}</td><td className="num">{r.failures}</td><td className="num">{fmtHours(r.compute_s)}</td><td className="num">{fmtHours(r.wall_s)}</td></tr>
              ))}</tbody></table></div>
          )}</Async>
        </Card>
        <Card title="Retry waste" right={<span className="muted">failed, then green on the same SHA</span>}>
          <Async state={retries}>{(rows) => rows.length === 0 ? <div className="muted">None in window.</div> : (
            <div className="scroll"><table><thead><tr><th>Workflow</th><th>SHA</th><th className="num">Failed runs</th><th className="num">Wasted</th></tr></thead>
              <tbody>{rows.slice(0, 12).map((r) => (
                <tr key={`${r.workflow}${r.head_sha}`}><td>{r.workflow}</td>
                  <td><a className="mono" href={`https://github.com/${repo}/commit/${r.head_sha}`} target="_blank" rel="noreferrer">{r.head_sha.slice(0, 8)}</a></td>
                  <td className="num">{r.failed_runs}</td><td className="num">{fmtDur(r.wasted_s)}</td></tr>
              ))}</tbody></table></div>
          )}</Async>
        </Card>
      </div>
    </>
  );
}
