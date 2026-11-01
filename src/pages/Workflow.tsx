import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { type Health, type JobStat, type Run, type StepStat, type TrendPoint, qs, useApi, useRange } from '../api';
import { ComputeTrend, DurationTrend, FailureTrend } from '../charts';
import { Async, Card, RangePicker } from '../components';
import { fmtDur, fmtPct } from '../format';
import { RunList } from '../RunList';

export default function Workflow({ health }: { health: Health | null }) {
  const name = decodeURIComponent(useParams().name ?? '');
  const [range] = useRange();
  const [job, setJob] = useState('');
  const q = qs({ range, workflow: name });
  const trend = useApi<TrendPoint[]>(`/api/trend${q}`, 60_000);
  const jobs = useApi<JobStat[]>(`/api/jobs${q}`, 60_000);
  const steps = useApi<StepStat[]>(`/api/steps${qs({ range, workflow: name, job })}`, 60_000);
  const runs = useApi<{ total: number; items: Run[] }>(`/api/runs${qs({ workflow: name, limit: 15, range })}`, 30_000);

  return (
    <>
      <div className="top"><div><h1>{name}</h1><div className="muted"><Link to="/">Overview</Link> / workflow</div></div><RangePicker /></div>
      <div className="grid g2">
        <Card title="Run duration per day"><Async state={trend}>{(d) => <DurationTrend data={d} />}</Async></Card>
        <Card title="Failure rate per day"><Async state={trend}>{(d) => <FailureTrend data={d} />}</Async></Card>
      </div>
      <Card title="Compute and queue wait per day"><Async state={trend}>{(d) => <ComputeTrend data={d} />}</Async></Card>

      <Card title="Jobs: execution time vs queue wait" className="flush">
        <Async state={jobs}>{(rows) => (
          <div className="scroll"><table>
            <thead><tr><th>Job</th><th className="num">Runs</th><th className="num">Exec median</th><th className="num">Exec mean</th><th className="num">Exec p90</th><th className="num">Queue median</th><th className="num">Queue p90</th><th className="num">Failure</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.job}>
                <td><button className="btn" onClick={() => setJob(job === r.job ? '' : r.job)} title="Show steps for this job">{r.job}</button></td>
                <td className="num">{r.exec.count}</td>
                <td className="num">{fmtDur(r.exec.median_s)}</td><td className="num">{fmtDur(r.exec.mean_s)}</td><td className="num">{fmtDur(r.exec.p90_s)}</td>
                <td className="num">{fmtDur(r.queue.median_s)}</td><td className="num">{fmtDur(r.queue.p90_s)}</td>
                <td className={`num ${r.failure_rate && r.failure_rate > 0.2 ? 'bad' : ''}`}>{fmtPct(r.failure_rate)}</td>
              </tr>
            ))}</tbody></table></div>
        )}</Async>
      </Card>

      <Card title={`Slowest steps${job ? ` in "${job}"` : ''}`} right={job && <button className="btn" onClick={() => setJob('')}>all jobs</button>} className="flush">
        <Async state={steps}>{(rows) => (
          <div className="scroll"><table>
            <thead><tr><th>Job</th><th>Step</th><th className="num">Runs</th><th className="num">Median</th><th className="num">Mean</th><th className="num">p90</th><th className="num">Total</th><th>Share</th></tr></thead>
            <tbody>{rows.slice(0, 40).map((r, i) => (
              <tr key={`${r.job}${r.step}${i}`}>
                <td className="muted">{r.job}</td><td>{r.step}</td><td className="num">{r.count}</td>
                <td className="num">{fmtDur(r.median_s)}</td><td className="num">{fmtDur(r.mean_s)}</td><td className="num">{fmtDur(r.p90_s)}</td>
                <td className="num">{fmtDur(r.total_s)}</td>
                <td style={{ width: 120 }}><div className="bar"><i style={{ width: `${Math.min(100, (r.total_s / rows[0].total_s) * 100)}%` }} /></div></td>
              </tr>
            ))}</tbody></table></div>
        )}</Async>
      </Card>

      <Card title="Recent runs" className="flush" right={<Link to={`/runs${qs({ workflow: name })}`}>all runs</Link>}>
        <Async state={runs}>{(d) => <RunList runs={d.items} repo={health?.repo} />}</Async>
      </Card>
    </>
  );
}
