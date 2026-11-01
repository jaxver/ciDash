import { Link } from 'react-router-dom';
import type { Run } from './api';
import { ExternalIcon, StatusIcon, statusLabel } from './components';
import { fmtAgo, fmtDur, prList } from './format';

/** GitHub-style workflow run rows: status, title, "Workflow #n: event by actor", branch, time and duration. */
export function RunList({ runs, repo }: { runs: Run[]; repo?: string }) {
  if (!runs.length) return <div className="muted pad">No runs match.</div>;
  return (
    <ul className="runs">
      {runs.map((run) => (
        <li key={run.id}>
          <StatusIcon status={run.status} conclusion={run.conclusion} size={18} />
          <div>
            <Link className="run-title" to={`/runs/${run.id}`}>{run.title || run.workflow_name}</Link>
            <div className="run-sub">
              <strong>{run.workflow_name}</strong>
              <span>#{run.run_number}{run.run_attempt > 1 ? ` (attempt ${run.run_attempt})` : ''}:</span>
              <span>{run.event} by {run.actor ?? 'unknown'}</span>
              {prList(run.prs).map((pr) => (
                <a key={pr} href={`https://github.com/${repo ?? ''}/pull/${pr}`} target="_blank" rel="noreferrer">#{pr}</a>
              ))}
              <span className="branch">{run.head_branch}</span>
            </div>
          </div>
          <div className="run-meta">
            <div title={run.created_at}>{fmtAgo(run.created_at)}</div>
            <div>{run.status === 'completed' ? fmtDur(run.duration_s) : statusLabel(run.status)}</div>
            <a href={run.html_url} target="_blank" rel="noreferrer" title="Open on GitHub">GitHub <ExternalIcon /></a>
          </div>
        </li>
      ))}
    </ul>
  );
}
