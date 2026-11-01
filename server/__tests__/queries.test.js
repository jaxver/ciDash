import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import {
  compareWindows, dailyTrend, getRun, listRuns, overview, prIteration,
  queueByLabel, retryWaste, runnerUtilization, stepStats, workflowStats,
} from '../metrics/queries.js';

let nextId = 1;

function addRun(db, o = {}) {
  const id = o.id ?? nextId++;
  const created = o.created_at ?? '2026-10-19T10:00:00Z';
  db.prepare(`INSERT INTO workflow_runs (id, repo, workflow_name, status, conclusion, head_sha, head_branch, event,
    created_at, run_started_at, updated_at, html_url, duration_s, run_attempt, jobs_synced_attempt, fetched_at)
    VALUES (?, 'o/r', ?, ?, ?, ?, 'main', 'pull_request', ?, ?, ?, 'u', ?, 1, 1, ?)`)
    .run(id, o.workflow ?? 'CI', o.status ?? 'completed', o.conclusion ?? 'success', o.sha ?? `sha${id}`,
      created, created, created, o.duration_s ?? 600, created);
  for (const pr of o.prs ?? []) db.prepare('INSERT INTO run_prs VALUES (?, ?)').run(id, pr);
  return id;
}

function addJob(db, runId, o = {}) {
  const id = o.id ?? nextId++ + 1000;
  db.prepare(`INSERT INTO jobs (id, run_id, run_attempt, name, status, conclusion, runner_name, labels, queue_s, exec_s,
    started_at, completed_at) VALUES (?, ?, 1, ?, 'completed', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, runId, o.name ?? 'build', o.conclusion ?? 'success', o.runner ?? 'runner-1',
      JSON.stringify(o.labels ?? ['self-hosted', 'linux']), o.queue_s ?? 60, o.exec_s ?? 300,
      o.started_at ?? '2026-10-19T10:00:00Z', o.completed_at ?? '2026-10-19T10:05:00Z');
  for (const [i, step] of (o.steps ?? []).entries()) {
    db.prepare(`INSERT INTO steps (job_id, number, name, status, conclusion, duration_s) VALUES (?, ?, ?, 'completed', 'success', ?)`)
      .run(id, i + 1, step[0], step[1]);
  }
  return id;
}

const RANGE = { from: '2026-10-19T00:00:00Z', to: '2026-10-21T00:00:00Z' };

test('workflowStats excludes skipped runs from timing and failure rate but counts them', () => {
  const db = openDb();
  addRun(db, { duration_s: 600 });
  addRun(db, { duration_s: 300, conclusion: 'failure' });
  addRun(db, { duration_s: 900, conclusion: 'cancelled' });
  addRun(db, { conclusion: 'skipped', duration_s: 1 });
  const [row] = workflowStats(db, RANGE);

  assert.equal(row.count, 3);
  assert.equal(row.skipped, 1);
  assert.equal(row.median_s, 600);
  assert.equal(row.failure_rate, 0.5, 'cancelled is neither a success nor a failure');
});

test('dailyTrend returns one point per UTC day in order', () => {
  const db = openDb();
  addRun(db, { created_at: '2026-10-20T10:00:00Z', duration_s: 200 });
  addRun(db, { created_at: '2026-10-19T10:00:00Z', duration_s: 600 });
  addRun(db, { created_at: '2026-10-19T11:00:00Z', duration_s: 1000 });
  const trend = dailyTrend(db, RANGE);

  assert.deepEqual(trend.map((p) => [p.day, p.runs, p.median_s]), [['2026-10-19', 2, 800], ['2026-10-20', 1, 200]]);
});

test('stepStats ranks steps by total time and honors the job filter', () => {
  const db = openDb();
  const a = addRun(db);
  const b = addRun(db);
  addJob(db, a, { steps: [['Checkout', 5], ['Test', 100]] });
  addJob(db, b, { steps: [['Checkout', 7], ['Test', 140]] });
  addJob(db, b, { name: 'lint', steps: [['Lint', 30]] });
  const rows = stepStats(db, RANGE, 'CI');

  assert.deepEqual(rows.map((r) => [r.job, r.step, r.total_s]), [['build', 'Test', 240], ['lint', 'Lint', 30], ['build', 'Checkout', 12]]);
  assert.equal(stepStats(db, RANGE, 'CI', 'lint').length, 1);
});

test('prIteration counts runs per PR, per workflow and per PR', () => {
  const db = openDb();
  addJob(db, addRun(db, { prs: [1] }), { exec_s: 100 });
  addJob(db, addRun(db, { prs: [1] }), { exec_s: 100 });
  addJob(db, addRun(db, { prs: [1] }), { exec_s: 100 });
  addRun(db, { prs: [2] });
  addRun(db, { prs: [2], conclusion: 'skipped' });
  const { per_workflow, per_pr } = prIteration(db, RANGE);

  assert.deepEqual(per_workflow, [{ workflow: 'CI', runs: 4, distinct_prs: 2, avg_runs_per_pr: 2, max_runs_per_pr: 3 }]);
  assert.deepEqual(per_pr.map((p) => [p.pr, p.runs, p.compute_s]), [[1, 3, 300], [2, 1, 0]]);
});

test('overview reports avg runs per PR and queue wait', () => {
  const db = openDb();
  addJob(db, addRun(db, { prs: [1] }), { queue_s: 100 });
  addJob(db, addRun(db, { prs: [1] }), { queue_s: 300 });
  const result = overview(db, RANGE);

  assert.equal(result.avg_runs_per_pr, 2);
  assert.equal(result.queue.median_s, 200);
  assert.equal(result.compute_s, 600);
});

test('retryWaste counts only failures that preceded a later green on the same SHA', () => {
  const db = openDb();
  addRun(db, { sha: 'x'.repeat(40), conclusion: 'failure', duration_s: 900, created_at: '2026-10-19T10:00:00Z' });
  addRun(db, { sha: 'x'.repeat(40), conclusion: 'success', duration_s: 600, created_at: '2026-10-19T11:00:00Z' });
  addRun(db, { sha: 'y'.repeat(40), conclusion: 'failure', duration_s: 500 }); // never went green: not "waste"
  const result = retryWaste(db, RANGE);

  assert.equal(result.length, 1);
  assert.deepEqual([result[0].failed_runs, result[0].wasted_s], [1, 900]);
});

test('runnerUtilization divides busy time by the observed span', () => {
  const db = openDb();
  const run = addRun(db);
  addJob(db, run, { runner: 'r1', exec_s: 3600, started_at: '2026-10-19T10:00:00Z', completed_at: '2026-10-19T11:00:00Z' });
  addJob(db, run, { runner: 'r2', exec_s: 1800, started_at: '2026-10-19T10:00:00Z', completed_at: '2026-10-19T12:00:00Z' });
  const rows = runnerUtilization(db, RANGE);
  const byRunner = Object.fromEntries(rows.map((r) => [r.runner, r]));

  assert.equal(byRunner.r1.utilization, 0.5, '3600s busy over a 2h observed span');
  assert.equal(byRunner.r2.utilization, 0.25);
});

test('runnerUtilization pools ephemeral GitHub-hosted runners into one row without a utilization figure', () => {
  const db = openDb();
  const run = addRun(db);
  addJob(db, run, { runner: 'GitHub Actions 1000001534', exec_s: 10 });
  addJob(db, run, { runner: 'GitHub Actions 1000001535', exec_s: 30 });
  addJob(db, run, { runner: 'Hosted Compute Agent', exec_s: 20 });
  addJob(db, run, { runner: 'windows-1', exec_s: 100 });
  const rows = runnerUtilization(db, RANGE);
  const hosted = rows.find((r) => r.runner === 'GitHub-hosted');

  assert.equal(rows.length, 2, 'three ephemeral runners collapse into one pool row');
  assert.deepEqual([hosted.jobs, hosted.busy_s, hosted.utilization], [3, 60, null]);
  assert.ok(rows.some((r) => r.runner === 'windows-1'));
});

test('queueByLabel groups by label set ignoring self-hosted', () => {
  const db = openDb();
  const run = addRun(db);
  addJob(db, run, { labels: ['self-hosted', 'windows'], queue_s: 600 });
  addJob(db, run, { labels: ['self-hosted', 'linux'], queue_s: 10 });
  assert.deepEqual(queueByLabel(db, RANGE).map((r) => [r.labels, r.median_s]), [['windows', 600], ['linux', 10]]);
});

test('compareWindows reports the median delta and keeps one-sided workflows', () => {
  const db = openDb();
  addRun(db, { workflow: 'A', duration_s: 1000, created_at: '2026-10-05T10:00:00Z' });
  addRun(db, { workflow: 'A', duration_s: 400, created_at: '2026-10-15T10:00:00Z' });
  addRun(db, { workflow: 'Old', duration_s: 50, created_at: '2026-10-05T10:00:00Z' });
  const result = compareWindows(db, { from: '2026-10-01T00:00:00Z', to: '2026-10-10T00:00:00Z' },
    { from: '2026-10-10T00:00:00Z', to: '2026-10-20T00:00:00Z' });
  const a = result.find((r) => r.workflow === 'A');

  assert.equal(a.delta_median_s, -600);
  assert.equal(result.find((r) => r.workflow === 'Old').after, null);
});

test('listRuns filters by PR and getRun returns jobs with steps', () => {
  const db = openDb();
  const withPr = addRun(db, { prs: [468] });
  addRun(db, { prs: [9] });
  addJob(db, withPr, { steps: [['Checkout', 5]] });
  const list = listRuns(db, { pr: 468 });

  assert.equal(list.total, 1);
  assert.equal(list.items[0].prs, '468');
  const detail = getRun(db, withPr);
  assert.equal(detail.jobs[0].steps[0].name, 'Checkout');
  assert.deepEqual(detail.jobs[0].labels, ['self-hosted', 'linux']);
  assert.equal(getRun(db, 99999), null);
});
