import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, getState } from '../db.js';
import { createSync } from '../github/sync.js';

const REPO = 'o/r';

function run(id, overrides = {}) {
  return {
    id,
    name: 'CI',
    workflow_id: 7,
    path: '.github/workflows/ci.yml',
    run_number: id,
    run_attempt: 1,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'feat',
    head_sha: 'a'.repeat(40),
    display_title: `run ${id}`,
    actor: { login: 'example-user' },
    pull_requests: [{ number: 468 }],
    created_at: '2026-10-19T10:00:00Z',
    run_started_at: '2026-10-19T10:00:00Z',
    updated_at: '2026-10-19T10:10:00Z',
    html_url: `https://github.com/${REPO}/actions/runs/${id}`,
    ...overrides,
  };
}

function job(id, runId, overrides = {}) {
  return {
    id,
    run_id: runId,
    run_attempt: 1,
    name: 'build',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-10-19T10:00:00Z',
    started_at: '2026-10-19T10:02:00Z',
    completed_at: '2026-10-19T10:08:00Z',
    runner_id: 3,
    runner_name: 'runner-1',
    runner_group_name: 'Default',
    labels: ['self-hosted', 'linux'],
    html_url: `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    steps: [
      { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success',
        started_at: '2026-10-19T10:02:00Z', completed_at: '2026-10-19T10:02:03Z' },
      { number: 2, name: 'Run tests', status: 'completed', conclusion: 'failure',
        started_at: '2026-10-19T10:02:03Z', completed_at: '2026-10-19T10:08:00Z' },
    ],
    ...overrides,
  };
}

/** Fake GitHub: routes by path prefix, records every call. */
function fakeGh(handlers) {
  const calls = [];
  return {
    calls,
    rate: { remaining: Infinity, resetAt: null },
    async get(path) {
      calls.push(path);
      for (const [prefix, handler] of handlers) {
        if (path.startsWith(prefix)) return handler(path);
      }
      throw new Error(`unrouted ${path}`);
    },
  };
}

const listRoute = `repos/${REPO}/actions/runs?`;
const jobsRoute = (id) => `repos/${REPO}/actions/runs/${id}/jobs`;

test('syncSlice stores runs with PRs and derived duration', async () => {
  const db = openDb();
  const gh = fakeGh([[listRoute, () => ({ total_count: 1, workflow_runs: [run(1)] })]]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');

  const row = db.prepare('SELECT * FROM workflow_runs WHERE id = 1').get();
  assert.equal(row.workflow_name, 'CI');
  assert.equal(row.duration_s, 600);
  assert.equal(row.actor, 'example-user');
  assert.equal(row.title, 'run 1');
  assert.deepEqual(db.prepare('SELECT pr_number FROM run_prs WHERE run_id = 1').all().map((r) => r.pr_number), [468]);
});

test('syncSlice bisects when a slice exceeds the 1000-result API cap', async () => {
  const db = openDb();
  const slices = [];
  const gh = fakeGh([[listRoute, (path) => {
    const range = decodeURIComponent(path.match(/created=([^&]+)/)[1]);
    slices.push(range);
    const [from, to] = range.split('..');
    const wide = from === '2026-10-19T00:00:00Z' && to === '2026-10-19T23:59:59Z';
    if (wide) return { total_count: 1500, workflow_runs: [] };
    return { total_count: 1, workflow_runs: [run(from < '2026-10-19T12' ? 11 : 12)] };
  }]]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');

  assert.equal(slices.length, 3, 'wide query plus two halves');
  assert.deepEqual(db.prepare('SELECT id FROM workflow_runs ORDER BY id').all().map((r) => r.id), [11, 12]);
});

test('syncJobs stores jobs with queue/exec seconds and steps', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 1, workflow_runs: [run(1)] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100, 1)] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();

  const stored = db.prepare('SELECT * FROM jobs WHERE id = 100').get();
  assert.equal(stored.queue_s, 120);
  assert.equal(stored.exec_s, 360);
  assert.equal(stored.runner_name, 'runner-1');
  assert.deepEqual(JSON.parse(stored.labels), ['self-hosted', 'linux']);
  const steps = db.prepare('SELECT number, name, conclusion, duration_s FROM steps WHERE job_id = 100 ORDER BY number').all();
  assert.deepEqual(steps.map((s) => [s.number, s.name, s.conclusion, s.duration_s]),
    [[1, 'Set up job', 'success', 3], [2, 'Run tests', 'failure', 357]]);
  assert.equal(db.prepare('SELECT jobs_synced_attempt FROM workflow_runs WHERE id = 1').get().jobs_synced_attempt, 1);
});

test('completed runs are never re-polled and skipped runs never fetch jobs', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 2, workflow_runs: [run(1), run(2, { conclusion: 'skipped' })] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100, 1)] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();
  const first = gh.calls.filter((c) => c.includes('/jobs')).length;
  await sync.syncJobs();
  const second = gh.calls.filter((c) => c.includes('/jobs')).length;

  assert.equal(first, 1, 'only the non-skipped run fetched jobs');
  assert.equal(second, 1, 'second pass fetched nothing');
});

test('a new run attempt re-fetches jobs and keeps the earlier attempt rows', async () => {
  const db = openDb();
  let attempt = 1;
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 1, workflow_runs: [run(1, { run_attempt: attempt })] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100 + attempt, 1, { run_attempt: attempt })] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();
  attempt = 2;
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();

  assert.deepEqual(db.prepare('SELECT id, run_attempt FROM jobs ORDER BY id').all().map((r) => [r.id, r.run_attempt]),
    [[101, 1], [102, 2]]);
});

test('refreshPending re-fetches only non-completed runs by id', async () => {
  const db = openDb();
  let state = { status: 'in_progress', conclusion: null };
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 2, workflow_runs: [run(1, state), run(2)] })],
    [`repos/${REPO}/actions/runs/1`, () => run(1, { status: 'completed', conclusion: 'success' })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  const refreshed = await sync.refreshPending();

  assert.equal(refreshed, 1);
  assert.equal(db.prepare('SELECT status FROM workflow_runs WHERE id = 1').get().status, 'completed');
  assert.deepEqual(gh.calls.filter((c) => /actions\/runs\/\d+$/.test(c)), [`repos/${REPO}/actions/runs/1`]);
});

test('in-progress runs get their jobs refreshed every pass (live view)', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 1, workflow_runs: [run(1, { status: 'in_progress', conclusion: null })] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100, 1, { status: 'in_progress', conclusion: null, completed_at: null })] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();
  await sync.syncJobs();

  assert.equal(gh.calls.filter((c) => c.includes('/jobs')).length, 2);
  assert.equal(db.prepare('SELECT exec_s FROM jobs WHERE id = 100').get().exec_s, null);
});

test('syncJobs stops cleanly when the rate-limit floor is reached', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 2, workflow_runs: [run(1), run(2)] })],
    [jobsRoute(1), () => { gh.rate.remaining = 10; return { total_count: 1, jobs: [job(100, 1)] }; }],
    [jobsRoute(2), () => ({ total_count: 1, jobs: [job(200, 2)] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO, rateFloor: 50, concurrency: 1 });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  const result = await sync.syncJobs();

  assert.equal(result.rateLimited, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, 1);
  assert.equal(db.prepare('SELECT jobs_synced_attempt FROM workflow_runs WHERE id = 2').get().jobs_synced_attempt, 0);
});

test('syncRunners records a snapshot of runner state', async () => {
  const db = openDb();
  const gh = fakeGh([[`repos/${REPO}/actions/runners`, () => ({
    runners: [{ id: 3, name: 'runner-1', os: 'Linux', status: 'online', busy: true, labels: [{ name: 'self-hosted' }, { name: 'linux' }] }],
  })]]);
  const sync = createSync({ db, gh, repo: REPO, now: () => new Date('2026-10-20T12:00:00Z') });
  await sync.syncRunners();

  const row = db.prepare('SELECT * FROM runner_state').get();
  assert.equal(row.ts, '2026-10-20T12:00:00.000Z');
  assert.equal(row.busy, 1);
  assert.deepEqual(JSON.parse(row.labels), ['self-hosted', 'linux']);
});

test('syncRecent advances the cursor and backfill covers each UTC day', async () => {
  const db = openDb();
  const ranges = [];
  const gh = fakeGh([
    [listRoute, (path) => { ranges.push(decodeURIComponent(path.match(/created=([^&]+)/)[1])); return { total_count: 0, workflow_runs: [] }; }],
    [`repos/${REPO}/actions/runners`, () => ({ runners: [] })],
    [`repos/${REPO}/pulls`, () => []],
  ]);
  const sync = createSync({ db, gh, repo: REPO, now: () => new Date('2026-10-20T12:00:00Z') });
  await sync.backfill(2);
  assert.deepEqual(ranges, [
    '2026-10-18T00:00:00Z..2026-10-18T23:59:59Z',
    '2026-10-19T00:00:00Z..2026-10-19T23:59:59Z',
    '2026-10-20T00:00:00Z..2026-10-20T12:00:00Z',
  ]);
  assert.equal(getState(db, 'runs_cursor'), '2026-10-20T12:00:00.000Z');

  ranges.length = 0;
  await sync.syncRecent();
  assert.equal(ranges.length, 1);
  assert.match(ranges[0], /^2026-10-20T11:00:00Z\.\.2026-10-20T12:00:00Z$/, 'overlaps the cursor by one hour');
});

test('run duration is derived from the last job completion; runs with no started job get none', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 2, workflow_runs: [
      run(1, { updated_at: '2026-10-19T22:00:00Z' }), // updated_at bumped hours after the jobs ended
      run(2, { updated_at: '2026-10-19T22:00:00Z', conclusion: 'cancelled' }),
    ] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100, 1)] })],
    [jobsRoute(2), () => ({ total_count: 1, jobs: [job(200, 2, { status: 'completed', conclusion: 'cancelled',
      started_at: null, completed_at: '2026-10-19T10:00:00Z', steps: [] })] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  assert.equal(db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 1').get().duration_s, 43200, 'provisional until jobs are known');
  await sync.syncJobs();

  assert.equal(db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 1').get().duration_s, 480);
  assert.equal(db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 2').get().duration_s, null);
});

test('re-listing a run keeps the job-derived duration instead of resetting it to updated_at', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 1, workflow_runs: [run(1, { updated_at: '2026-10-19T22:00:00Z' })] })],
    [jobsRoute(1), () => ({ total_count: 1, jobs: [job(100, 1)] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  const durationOf = () => db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 1').get().duration_s;
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();
  assert.equal(durationOf(), 480);
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  assert.equal(durationOf(), 480, 'a later listing of the same attempt must not overwrite the job-derived value');
});

test('skipped runs never get a duration: they run no job, and GitHub gives them no job timing', async () => {
  const db = openDb();
  const gh = fakeGh([[listRoute, () => ({ total_count: 1, workflow_runs: [run(1, { conclusion: 'skipped', updated_at: '2026-10-19T13:00:00Z' })] })]]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  assert.equal(db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 1').get().duration_s, null);
});

test('syncPulls stores PRs and attributes runs that GitHub left without pull_requests', async () => {
  const db = openDb();
  const pr = (number, ref, extra = {}) => ({ number, title: `PR ${number}`, state: 'closed', user: { login: 'example-user' },
    head: { ref, sha: 'b'.repeat(40) }, created_at: '2026-10-18T00:00:00Z', updated_at: '2026-10-19T12:00:00Z',
    closed_at: '2026-10-19T12:00:00Z', merged_at: null, html_url: `https://github.com/${REPO}/pull/${number}`, ...extra });
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 3, workflow_runs: [
      run(1, { pull_requests: [], head_branch: 'feat/x' }),
      run(2, { pull_requests: [], head_branch: 'feat/x', created_at: '2026-10-25T10:00:00Z' }), // branch reused after PR closed
      run(3, { pull_requests: [], head_branch: 'main', event: 'push' }),
    ] })],
    [`repos/${REPO}/pulls`, () => [pr(500, 'feat/x'), pr(501, 'other')]],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-25T23:59:59Z');
  await sync.syncPulls('2026-10-01T00:00:00Z');
  sync.attributeRuns();

  const attributed = db.prepare('SELECT run_id, pr_number FROM run_prs ORDER BY run_id').all().map((r) => [r.run_id, r.pr_number]);
  assert.deepEqual(attributed, [[1, 500]], 'only the run inside the PR lifetime, never main pushes');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pulls').get().n, 2);
});

test('migrations repair durations and bogus skipped-job times written by earlier versions', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MIGRATIONS, migrate } = await import('../db.js');
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATIONS[0]);
  db.exec('PRAGMA user_version = 1');
  const insertRun = db.prepare(`INSERT INTO workflow_runs (id, repo, workflow_name, status, conclusion, created_at, run_started_at,
    updated_at, html_url, duration_s, run_attempt, jobs_synced_attempt, fetched_at)
    VALUES (?, 'o/r', 'W', 'completed', 'success', '2026-10-18T01:00:00Z', '2026-10-18T01:00:00Z', '2026-10-18T13:00:00Z', 'u', 43200, 1, 1, 'x')`);
  insertRun.run(1);
  insertRun.run(2);
  insertRun.run(3);
  db.prepare("UPDATE workflow_runs SET jobs_synced_attempt = 0 WHERE id = 3").run();
  db.prepare(`INSERT INTO jobs (id, run_id, run_attempt, name, status, conclusion, runner_name, queue_s, exec_s, started_at, completed_at)
    VALUES (10, 1, 1, 'b', 'completed', 'success', 'r1', 60, 600, '2026-10-18T01:01:00Z', '2026-10-18T01:11:00Z'),
           (11, 1, 1, 's', 'completed', 'skipped', NULL, 0, -6000, '2026-10-18T01:09:00Z', '2026-10-18T00:00:00Z')`).run();
  migrate(db);

  const durations = Object.fromEntries(db.prepare('SELECT id, duration_s FROM workflow_runs').all().map((r) => [r.id, r.duration_s]));
  assert.equal(durations[1], 660, 'derived from the last executed job end');
  assert.equal(db.prepare('SELECT exec_s FROM jobs WHERE id = 11').get().exec_s, null, 'skipped job time cleared');
  assert.equal(db.prepare('SELECT exec_s FROM jobs WHERE id = 10').get().exec_s, 600);
  assert.equal(durations[2], null, 'synced run with no jobs has no runtime');
  assert.equal(durations[3], 43200, 'unsynced run keeps its provisional value until jobs arrive');
});

test('skipped jobs and jobs never picked up by a runner have no queue or exec time', async () => {
  const db = openDb();
  const gh = fakeGh([
    [listRoute, () => ({ total_count: 1, workflow_runs: [run(1)] })],
    [jobsRoute(1), () => ({ total_count: 3, jobs: [
      job(100, 1),
      // GitHub reports skipped jobs with completed_at hours BEFORE started_at
      job(101, 1, { conclusion: 'skipped', runner_name: null, started_at: '2026-10-19T10:09:00Z', completed_at: '2026-10-19T08:00:00Z' }),
      // cancelled while still queued: never reached a runner, so its "wait" is not runner pickup time
      job(102, 1, { conclusion: 'cancelled', runner_name: null, started_at: '2026-10-19T10:30:00Z', completed_at: '2026-10-19T10:30:00Z' }),
    ] })],
  ]);
  const sync = createSync({ db, gh, repo: REPO });
  await sync.syncSlice('2026-10-19T00:00:00Z', '2026-10-19T23:59:59Z');
  await sync.syncJobs();

  const byId = Object.fromEntries(db.prepare('SELECT id, queue_s, exec_s FROM jobs').all().map((r) => [r.id, r]));
  assert.deepEqual([byId[100].queue_s, byId[100].exec_s], [120, 360]);
  assert.deepEqual([byId[101].queue_s, byId[101].exec_s], [null, null]);
  assert.deepEqual([byId[102].queue_s, byId[102].exec_s], [null, null]);
  assert.equal(db.prepare('SELECT duration_s FROM workflow_runs WHERE id = 1').get().duration_s, 480,
    'run wall time ignores skipped/never-run jobs');
});
