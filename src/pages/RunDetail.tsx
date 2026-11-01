import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { type Health, type Job, type RunDetail as Detail, useApi } from '../api';
import { Async, Card, ExternalIcon, StatusIcon, statusLabel } from '../components';
import { fmtAgo, fmtDateTime, fmtDur, stepUrl } from '../format';

/** "grumpy / review" -> group "grumpy", leaf "review" (reusable-workflow jobs), like GitHub's sidebar. */
const split = (name: string) => {
  const index = name.lastIndexOf(' / ');
  return index < 0 ? { group: '', leaf: name } : { group: name.slice(0, index), leaf: name.slice(index + 3) };
};

function StepWaterfall({ job }: { job: Job }) {
  const start = job.started_at ? Date.parse(job.started_at) : null;
  const end = job.completed_at ? Date.parse(job.completed_at) : start && job.steps.length ? Math.max(...job.steps.map((s) => (s.completed_at ? Date.parse(s.completed_at) : start))) : null;
  const span = start && end && end > start ? end - start : null;
  const slowest = Math.max(0, ...job.steps.map((s) => s.duration_s ?? 0));
  return (
    <div>
      {job.steps.map((step) => {
        const offset = span && step.started_at ? ((Date.parse(step.started_at) - start!) / span) * 100 : 0;
        const width = span && step.duration_s !== null ? Math.max(0.6, (step.duration_s * 1000 / span) * 100) : 0;
        const tone = step.conclusion === 'failure' ? 'bad' : step.duration_s === slowest && slowest >= 30 ? 'slow' : '';
        return (
          <div className="step" key={step.number}>
            <StatusIcon status={step.status} conclusion={step.conclusion} />
            <a className="name" href={stepUrl(job.html_url, step.number)} target="_blank" rel="noreferrer" title={`${step.name} — open this step's logs on GitHub`}>{step.name}</a>
            <div className="wf" title={step.started_at ?? ''}><i className={tone} style={{ left: `${Math.min(offset, 99.4)}%`, width: `${Math.min(width, 100 - offset)}%` }} /></div>
            <div className="t">{step.status === 'completed' ? fmtDur(step.duration_s) : step.status === 'in_progress' ? 'running' : '–'}</div>
          </div>
        );
      })}
      {!job.steps.length && <div className="muted pad">No step data stored for this job yet.</div>}
    </div>
  );
}

export default function RunDetail({ health }: { health: Health | null }) {
  const { id } = useParams();
  const [selected, setSelected] = useState<number | null>(null);
  const [attemptPick, setAttemptPick] = useState<number | null>(null);
  const state = useApi<Detail>(`/api/runs/${id}`, 15_000);

  const shown = useMemo(() => {
    if (!state.data) return null;
    const attempts = [...new Set(state.data.jobs.map((j) => j.run_attempt))].sort((a, b) => b - a);
    const attempt = attemptPick ?? attempts[0] ?? state.data.run.run_attempt;
    const jobs = state.data.jobs.filter((j) => j.run_attempt === attempt);
    const current = jobs.find((j) => j.id === selected) ?? jobs.find((j) => j.conclusion === 'failure') ?? jobs[0] ?? null;
    return { attempts, attempt, jobs, current };
  }, [state.data, selected, attemptPick]);

  return (
    <Async state={state}>{({ run }) => {
      const { attempts, attempt, jobs, current } = shown!;
      const groups = new Map<string, Job[]>();
      for (const job of jobs) { const g = split(job.name).group; groups.set(g, [...(groups.get(g) ?? []), job]); }
      const queueWait = current?.queue_s ?? null;
      return (
        <>
          <div className="top">
            <div>
              <div className="muted"><Link to="/">Overview</Link> / <Link to={`/workflows/${encodeURIComponent(run.workflow_name)}`}>{run.workflow_name}</Link></div>
              <h1><StatusIcon status={run.status} conclusion={run.conclusion} size={22} /> {run.title || run.workflow_name} <span className="muted">#{run.run_number}</span></h1>
              <div className="muted">{run.event} by {run.actor} · <span className="branch">{run.head_branch}</span> · {fmtAgo(run.created_at)}
                {run.prs.map((pr) => <span key={pr}> · <a href={`https://github.com/${health?.repo}/pull/${pr}`} target="_blank" rel="noreferrer">PR #{pr}</a></span>)}</div>
            </div>
            <div>
              <a className="btn" style={{ display: 'inline-block', padding: '5px 12px', border: '1px solid var(--border)', borderRadius: 6 }} href={run.html_url} target="_blank" rel="noreferrer">Open on GitHub <ExternalIcon /></a>
            </div>
          </div>

          <div className="run-layout">
            <aside>
              <Card title="Summary">
                <dl className="facts">
                  <dt>Status</dt><dd>{statusLabel(run.status, run.conclusion)}</dd>
                  <dt>Total duration</dt><dd>{run.status === 'completed' ? fmtDur(run.duration_s) : 'running'}</dd>
                  <dt>Started</dt><dd>{fmtDateTime(run.run_started_at ?? run.created_at)}</dd>
                  <dt>Attempt</dt><dd>{attempts.length > 1
                    ? <select value={attempt} onChange={(e) => { setAttemptPick(Number(e.target.value)); setSelected(null); }}>{attempts.map((a) => <option key={a} value={a}>{a}</option>)}</select>
                    : attempt}</dd>
                  <dt>Commit</dt><dd><a className="mono" href={`https://github.com/${health?.repo}/commit/${run.head_sha}`} target="_blank" rel="noreferrer">{run.head_sha?.slice(0, 8)}</a></dd>
                  {run.workflow_path && <><dt>Workflow file</dt><dd><a href={`https://github.com/${health?.repo}/blob/${run.head_sha}/${run.workflow_path}`} target="_blank" rel="noreferrer">{run.workflow_path.split('/').pop()}</a></dd></>}
                </dl>
              </Card>
              <Card title="Jobs" className="jobs-nav">
                {jobs.length === 0 && <div className="muted">{run.conclusion === 'skipped' ? 'Run was skipped: no jobs.' : 'Job detail not fetched yet.'}</div>}
                {[...groups].map(([group, items]) => (
                  <div key={group}>
                    {group && <div className="grp">{group}</div>}
                    {items.map((job) => (
                      <button key={job.id} className={`${job.id === current?.id ? 'on' : ''} ${job.conclusion === 'skipped' ? 'skipped' : ''}`} onClick={() => setSelected(job.id)}>
                        <StatusIcon status={job.status} conclusion={job.conclusion} />
                        <span>{split(job.name).leaf}</span>
                        <span className="dur">{fmtDur(job.exec_s)}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </Card>
            </aside>

            <div>
              {current ? (
                <Card
                  title={<><StatusIcon status={current.status} conclusion={current.conclusion} /> {current.name}</>}
                  right={<a href={current.html_url} target="_blank" rel="noreferrer">View logs on GitHub <ExternalIcon /></a>}
                >
                  <dl className="facts" style={{ marginBottom: 12 }}>
                    <dt>Runner</dt><dd>{current.runner_name ?? '–'} {current.labels.filter((l) => l !== 'self-hosted').map((l) => <span className="tag" key={l}>{l}</span>)}</dd>
                    <dt>Queue wait</dt><dd>{fmtDur(queueWait)}</dd>
                    <dt>Execution</dt><dd>{current.status === 'completed' ? fmtDur(current.exec_s) : 'running'}</dd>
                    <dt>Started</dt><dd>{fmtDateTime(current.started_at)}</dd>
                  </dl>
                  <StepWaterfall job={current} />
                  <div className="muted" style={{ marginTop: 10, fontSize: 12 }}>Step names link to the same step on GitHub, where the log lines live (log text requires a GitHub session and is not stored here). The bar shows when each step ran inside the job; the slowest step (30s or more) is highlighted.</div>
                </Card>
              ) : <Card><div className="muted">Select a job.</div></Card>}
            </div>
          </div>
        </>
      );
    }}</Async>
  );
}
