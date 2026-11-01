import { groupBy, mean, median, percentile, summarize } from './stats.js';

/**
 * All dashboard analytics. Windows are [from, to) on a run's created_at (ISO strings).
 * "Duration" means run wall time (run_started_at -> updated_at); "compute" is the sum of job execution time.
 */

const DEFAULT_FROM = '0000-01-01T00:00:00Z';
const DEFAULT_TO = '9999-12-31T00:00:00Z';
const win = ({ from, to } = {}) => ({ from: from || DEFAULT_FROM, to: to || DEFAULT_TO });

const timedRuns = (db, w, workflow) =>
  db.prepare(`
    SELECT id, workflow_name, status, conclusion, duration_s, created_at, head_sha, head_branch, run_attempt
    FROM workflow_runs
    WHERE created_at >= @from AND created_at < @to AND status = 'completed'
      AND conclusion IS NOT 'skipped' AND duration_s IS NOT NULL AND jobs_synced_attempt = run_attempt
      AND (@workflow IS NULL OR workflow_name = @workflow)`).all({ ...w, workflow: workflow ?? null });

const failureRate = (rows) => {
  const failed = rows.filter((r) => r.conclusion === 'failure').length;
  const decided = rows.filter((r) => r.conclusion === 'success' || r.conclusion === 'failure').length;
  return decided ? failed / decided : null;
};

export function overview(db, range) {
  const w = win(range);
  const runs = timedRuns(db, w);
  const compute = db.prepare(`
    SELECT COALESCE(SUM(j.exec_s), 0) AS exec_s, AVG(j.queue_s) AS avg_queue_s, COUNT(j.id) AS jobs
    FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to`).get(w);
  const queue = db.prepare(`
    SELECT j.queue_s FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND j.queue_s IS NOT NULL`).all(w).map((r) => r.queue_s);
  const prs = db.prepare(`
    SELECT COUNT(DISTINCT p.pr_number) AS prs, COUNT(*) AS pr_runs
    FROM run_prs p JOIN workflow_runs r ON r.id = p.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND r.conclusion IS NOT 'skipped'`).get(w);
  const skipped = db.prepare(`
    SELECT COUNT(*) AS n FROM workflow_runs WHERE created_at >= @from AND created_at < @to AND conclusion = 'skipped'`).get(w).n;
  return {
    runs: runs.length,
    skipped_runs: skipped,
    failure_rate: failureRate(runs),
    duration: summarize(runs.map((r) => r.duration_s)),
    compute_s: compute.exec_s,
    jobs: compute.jobs,
    queue: summarize(queue),
    distinct_prs: prs.prs,
    avg_runs_per_pr: prs.prs ? prs.pr_runs / prs.prs : null,
  };
}

export function workflowStats(db, range) {
  const w = win(range);
  const runs = timedRuns(db, w);
  const skipped = new Map(db.prepare(`
    SELECT workflow_name, COUNT(*) AS n FROM workflow_runs
    WHERE created_at >= @from AND created_at < @to AND conclusion = 'skipped' GROUP BY workflow_name`).all(w)
    .map((r) => [r.workflow_name, r.n]));
  const compute = new Map(db.prepare(`
    SELECT r.workflow_name, SUM(j.exec_s) AS exec_s, AVG(j.queue_s) AS avg_queue_s
    FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to GROUP BY r.workflow_name`).all(w)
    .map((r) => [r.workflow_name, r]));
  const rows = [...groupBy(runs, (r) => r.workflow_name)].map(([name, items]) => ({
    workflow: name,
    ...summarize(items.map((r) => r.duration_s)),
    success: items.filter((r) => r.conclusion === 'success').length,
    failure: items.filter((r) => r.conclusion === 'failure').length,
    cancelled: items.filter((r) => r.conclusion === 'cancelled').length,
    skipped: skipped.get(name) ?? 0,
    failure_rate: failureRate(items),
    compute_s: compute.get(name)?.exec_s ?? 0,
    avg_queue_s: compute.get(name)?.avg_queue_s ?? null,
  }));
  return rows.sort((a, b) => b.total_s - a.total_s);
}

/** Per-UTC-day median/p90 run duration, failure rate and compute — the "is CI getting faster" view. */
export function dailyTrend(db, range, workflow) {
  const w = win(range);
  const runs = timedRuns(db, w, workflow);
  const compute = new Map(db.prepare(`
    SELECT substr(r.created_at, 1, 10) AS day, SUM(j.exec_s) AS exec_s, AVG(j.queue_s) AS avg_queue_s
    FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND (@workflow IS NULL OR r.workflow_name = @workflow)
    GROUP BY day`).all({ ...w, workflow: workflow ?? null }).map((r) => [r.day, r]));
  return [...groupBy(runs, (r) => r.created_at.slice(0, 10))]
    .map(([day, items]) => ({
      day,
      runs: items.length,
      median_s: median(items.map((r) => r.duration_s)),
      mean_s: mean(items.map((r) => r.duration_s)),
      p90_s: percentile(items.map((r) => r.duration_s), 0.9),
      failure_rate: failureRate(items),
      compute_s: compute.get(day)?.exec_s ?? 0,
      avg_queue_s: compute.get(day)?.avg_queue_s ?? null,
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** Per job name: execution time and queue wait separated. */
export function jobStats(db, range, workflow) {
  const w = win(range);
  const rows = db.prepare(`
    SELECT j.name, j.exec_s, j.queue_s, j.conclusion FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND j.status = 'completed' AND j.conclusion IS NOT 'skipped'
      AND (@workflow IS NULL OR r.workflow_name = @workflow)`).all({ ...w, workflow: workflow ?? null });
  return [...groupBy(rows, (r) => r.name)]
    .map(([name, items]) => ({
      job: name,
      exec: summarize(items.map((r) => r.exec_s).filter((v) => v !== null)),
      queue: summarize(items.map((r) => r.queue_s).filter((v) => v !== null)),
      failure_rate: failureRate(items),
    }))
    .sort((a, b) => b.exec.total_s - a.exec.total_s);
}

/** Slowest steps (by total time) for a workflow, optionally narrowed to one job. */
export function stepStats(db, range, workflow, job) {
  const w = win(range);
  const rows = db.prepare(`
    SELECT j.name AS job, s.name AS step, s.duration_s, s.conclusion
    FROM steps s JOIN jobs j ON j.id = s.job_id JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND s.duration_s IS NOT NULL
      AND s.status = 'completed' AND s.conclusion IS NOT 'skipped'
      AND (@workflow IS NULL OR r.workflow_name = @workflow) AND (@job IS NULL OR j.name = @job)`)
    .all({ ...w, workflow: workflow ?? null, job: job ?? null });
  return [...groupBy(rows, (r) => `${r.job}\u0000${r.step}`)]
    .map(([key, items]) => {
      const [jobName, step] = key.split('\u0000');
      return { job: jobName, step, ...summarize(items.map((r) => r.duration_s)),
        failure_rate: failureRate(items) };
    })
    .sort((a, b) => b.total_s - a.total_s);
}

/** How many CI runs a PR consumes, per workflow and per PR. */
export function prIteration(db, range) {
  const w = win(range);
  const rows = db.prepare(`
    SELECT p.pr_number, r.workflow_name, r.id, r.conclusion, r.duration_s,
           COALESCE((SELECT SUM(exec_s) FROM jobs WHERE run_id = r.id), 0) AS compute_s
    FROM run_prs p JOIN workflow_runs r ON r.id = p.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND r.status = 'completed' AND r.conclusion IS NOT 'skipped'`).all(w);
  const perWorkflow = [...groupBy(rows, (r) => r.workflow_name)].map(([workflow, items]) => {
    const perPr = [...groupBy(items, (r) => r.pr_number)].map(([, runs]) => runs.length);
    return { workflow, runs: items.length, distinct_prs: perPr.length,
      avg_runs_per_pr: items.length / perPr.length, max_runs_per_pr: Math.max(...perPr) };
  }).sort((a, b) => b.runs - a.runs);
  const perPr = [...groupBy(rows, (r) => r.pr_number)].map(([pr, items]) => ({
    pr: pr,
    runs: items.length,
    failures: items.filter((r) => r.conclusion === 'failure').length,
    compute_s: items.reduce((a, r) => a + r.compute_s, 0),
    wall_s: items.reduce((a, r) => a + (r.duration_s ?? 0), 0),
  })).sort((a, b) => b.compute_s - a.compute_s);
  return { per_workflow: perWorkflow, per_pr: perPr };
}

/** Failed runs that were later green on the same SHA, plus time lost to re-run attempts. */
export function retryWaste(db, range) {
  const w = win(range);
  const rows = db.prepare(`
    SELECT workflow_name, head_sha, conclusion, duration_s, created_at FROM workflow_runs
    WHERE created_at >= @from AND created_at < @to AND status = 'completed' AND head_sha IS NOT NULL
      AND conclusion IN ('success', 'failure') ORDER BY created_at`).all(w);
  const out = [];
  for (const [, items] of groupBy(rows, (r) => `${r.workflow_name}\u0000${r.head_sha}`)) {
    const lastGreen = items.map((r) => r.conclusion).lastIndexOf('success');
    if (lastGreen < 0) continue;
    const failedBefore = items.slice(0, lastGreen).filter((r) => r.conclusion === 'failure');
    if (!failedBefore.length) continue;
    out.push({ workflow: items[0].workflow_name, head_sha: items[0].head_sha.slice(0, 12),
      failed_runs: failedBefore.length, wasted_s: failedBefore.reduce((a, r) => a + r.duration_s, 0),
      last_failed_at: failedBefore.at(-1).created_at });
  }
  return out.sort((a, b) => b.wasted_s - a.wasted_s);
}

/** Utilization per runner = busy seconds (sum of job exec) / seconds in the window. */
export function runnerUtilization(db, range) {
  const w = win(range);
  const bounds = db.prepare(`
    SELECT MIN(j.started_at) AS first, MAX(j.completed_at) AS last FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND j.runner_name IS NOT NULL`).get(w);
  const spanS = (Math.min(Date.parse(w.to), Date.parse(bounds.last ?? w.to)) -
    Math.max(Date.parse(w.from), Date.parse(bounds.first ?? w.from))) / 1000;
  const rows = db.prepare(`
    SELECT j.runner_name, j.exec_s, j.queue_s, j.conclusion FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND j.runner_name IS NOT NULL AND j.status = 'completed'
      AND j.runner_name != ''`).all(w);
  // GitHub-hosted runners are ephemeral (one job each, new name every time): pool them, utilization is meaningless.
  const pooled = (name) => (/^(GitHub Actions \d+|Hosted Compute Agent)$/.test(name) ? 'GitHub-hosted' : name);
  return [...groupBy(rows, (r) => pooled(r.runner_name))].map(([runner, items]) => {
    const busy = items.reduce((a, r) => a + (r.exec_s ?? 0), 0);
    return { runner, jobs: items.length, busy_s: busy,
      utilization: runner !== 'GitHub-hosted' && spanS > 0 ? Math.min(1, busy / spanS) : null,
      median_exec_s: median(items.map((r) => r.exec_s).filter((v) => v !== null)),
      failure_rate: failureRate(items) };
  }).sort((a, b) => b.busy_s - a.busy_s);
}

/** Queue wait per runner label set — the "waiting for a runner" cost. */
export function queueByLabel(db, range) {
  const w = win(range);
  const rows = db.prepare(`
    SELECT j.labels, j.queue_s FROM jobs j JOIN workflow_runs r ON r.id = j.run_id
    WHERE r.created_at >= @from AND r.created_at < @to AND j.queue_s IS NOT NULL AND j.status = 'completed'`).all(w);
  return [...groupBy(rows, (r) => JSON.parse(r.labels || '[]').filter((l) => l !== 'self-hosted').sort().join(', ') || 'self-hosted')]
    .map(([labels, items]) => ({ labels, ...summarize(items.map((r) => r.queue_s)) }))
    .sort((a, b) => b.total_s - a.total_s);
}

/** Before/after comparison of two windows, by workflow median run duration. */
export function compareWindows(db, a, b) {
  const before = new Map(workflowStats(db, a).map((r) => [r.workflow, r]));
  const after = new Map(workflowStats(db, b).map((r) => [r.workflow, r]));
  return [...new Set([...before.keys(), ...after.keys()])].map((workflow) => {
    const x = before.get(workflow);
    const y = after.get(workflow);
    return {
      workflow,
      before: x ? { runs: x.count, median_s: x.median_s, total_s: x.total_s, failure_rate: x.failure_rate } : null,
      after: y ? { runs: y.count, median_s: y.median_s, total_s: y.total_s, failure_rate: y.failure_rate } : null,
      delta_median_s: x && y ? y.median_s - x.median_s : null,
    };
  }).sort((p, q) => Math.abs(q.delta_median_s ?? 0) - Math.abs(p.delta_median_s ?? 0));
}

export function listRuns(db, { workflow, status, conclusion, branch, pr, event, limit = 25, offset = 0, from, to } = {}) {
  const w = win({ from, to });
  const where = [`r.created_at >= @from AND r.created_at < @to`];
  const params = { ...w };
  if (workflow) { where.push('r.workflow_name = @workflow'); params.workflow = workflow; }
  if (status) { where.push('r.status = @status'); params.status = status; }
  if (conclusion) { where.push('r.conclusion = @conclusion'); params.conclusion = conclusion; }
  if (branch) { where.push('r.head_branch = @branch'); params.branch = branch; }
  if (event) { where.push('r.event = @event'); params.event = event; }
  if (pr) { where.push('EXISTS (SELECT 1 FROM run_prs p WHERE p.run_id = r.id AND p.pr_number = @pr)'); params.pr = Number(pr); }
  const clause = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM workflow_runs r WHERE ${clause}`).get(params).n;
  const items = db.prepare(`
    SELECT r.*, (SELECT GROUP_CONCAT(pr_number) FROM run_prs WHERE run_id = r.id) AS prs
    FROM workflow_runs r WHERE ${clause} ORDER BY r.created_at DESC, r.id DESC LIMIT @limit OFFSET @offset`).all({ ...params, limit, offset });
  return { total, items };
}

export function getRun(db, id) {
  const run = db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(id);
  if (!run) return null;
  run.prs = db.prepare('SELECT pr_number FROM run_prs WHERE run_id = ?').all(id).map((r) => r.pr_number);
  const jobs = db.prepare('SELECT * FROM jobs WHERE run_id = ? ORDER BY run_attempt DESC, started_at, id').all(id);
  const steps = db.prepare(`SELECT s.* FROM steps s JOIN jobs j ON j.id = s.job_id WHERE j.run_id = ? ORDER BY s.job_id, s.number`).all(id);
  const byJob = groupBy(steps, (s) => s.job_id);
  return { run, jobs: jobs.map((job) => ({ ...job, labels: JSON.parse(job.labels || '[]'), steps: byJob.get(job.id) ?? [] })) };
}

export function filterOptions(db) {
  const col = (sql) => db.prepare(sql).all().map((r) => Object.values(r)[0]);
  return {
    workflows: col('SELECT DISTINCT workflow_name FROM workflow_runs ORDER BY 1'),
    branches: col('SELECT head_branch FROM workflow_runs GROUP BY head_branch ORDER BY COUNT(*) DESC LIMIT 50'),
    events: col('SELECT DISTINCT event FROM workflow_runs ORDER BY 1'),
    first_run_at: db.prepare('SELECT MIN(created_at) AS v FROM workflow_runs').get().v,
    last_run_at: db.prepare('SELECT MAX(created_at) AS v FROM workflow_runs').get().v,
  };
}
