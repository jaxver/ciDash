import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createApp, parseRange } from '../app.js';
import { collectHost } from '../collectors/hosts.js';

const NOW = new Date('2026-10-20T12:00:00Z');

async function withServer(db, fn) {
  const app = createApp({ db, config: { repo: 'o/r' }, now: () => NOW });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(async (path) => { const r = await fetch(base + path); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }; }); }
  finally { server.close(); }
}

function seed(db) {
  db.prepare(`INSERT INTO workflow_runs (id, repo, workflow_name, status, conclusion, created_at, run_started_at, updated_at,
    html_url, duration_s, fetched_at, head_branch, event, jobs_synced_attempt) VALUES (1, 'o/r', 'CI', 'completed', 'success',
    '2026-10-20T08:00:00Z', '2026-10-20T08:00:00Z', '2026-10-20T08:10:00Z', 'https://github.com/o/r/actions/runs/1', 600,
    '2026-10-19T10:10:00Z', 'main', 'push', 1)`).run();
  db.prepare("INSERT INTO run_prs VALUES (1, 468)").run();
  db.prepare(`INSERT INTO jobs (id, run_id, name, status, conclusion, runner_name, labels, queue_s, exec_s, html_url)
    VALUES (10, 1, 'build', 'completed', 'success', 'runner-1', '["self-hosted","linux"]', 30, 500, 'https://github.com/o/r/actions/runs/1/job/10')`).run();
  db.prepare(`INSERT INTO steps (job_id, number, name, status, conclusion, duration_s) VALUES (10, 1, 'Checkout', 'completed', 'success', 4)`).run();
  db.prepare(`INSERT INTO runner_state VALUES ('2026-10-20T11:59:00.000Z', 3, 'runner-1', 'Linux', 'online', 1, '["self-hosted"]')`).run();
}

test('parseRange supports presets, all, and explicit bounds', () => {
  assert.equal(parseRange({ range: '7d' }, NOW).from, '2026-10-13T12:00:00.000Z');
  assert.equal(parseRange({ range: 'all' }, NOW).from, '0000-01-01T00:00:00Z');
  assert.deepEqual(parseRange({ from: '2026-10-01T00:00:00Z', to: '2026-10-05T00:00:00Z' }, NOW),
    { from: '2026-10-01T00:00:00Z', to: '2026-10-05T00:00:00Z' });
  assert.equal(parseRange({}, NOW).from, '2026-10-06T12:00:00.000Z', 'defaults to 14d');
});

test('API serves overview, run list/detail with GitHub links, runners and 404s', async () => {
  const db = openDb();
  seed(db);
  await withServer(db, async (get) => {
    const overview = JSON.parse((await get('/api/overview?range=14d')).body);
    assert.equal(overview.runs, 1);
    assert.equal(overview.avg_runs_per_pr, 1);

    const list = JSON.parse((await get('/api/runs?pr=468')).body);
    assert.equal(list.total, 1);
    assert.equal(list.items[0].html_url, 'https://github.com/o/r/actions/runs/1');

    const detail = JSON.parse((await get('/api/runs/1')).body);
    assert.equal(detail.jobs[0].html_url, 'https://github.com/o/r/actions/runs/1/job/10');
    assert.equal(detail.jobs[0].steps[0].name, 'Checkout');

    assert.equal((await get('/api/runs/999')).status, 404);

    const runners = JSON.parse((await get('/api/runners')).body);
    assert.equal(runners.github[0].busy, true);
    assert.equal(runners.utilization[0].runner, 'runner-1');

    const health = JSON.parse((await get('/api/health')).body);
    assert.equal(health.counts.runs, 1);
  });
});

test('/api/runners marks host samples older than 3 collection intervals as stale', async () => {
  const db = openDb();
  seed(db);
  const probe = JSON.stringify({ cpu: 41, memUsed: 8e9, memTotal: 32e9, diskFree: 1e11, diskTotal: 5e11, workers: 1, listeners: 1, workerMem: 2e9, uptimeS: 3600 });
  await collectHost(db, { name: 'nuc-ci', kind: 'windows', ssh: 'x' }, { exec: async () => probe, ts: '2026-10-20T11:58:00.000Z' }); // 120s before NOW
  await collectHost(db, { name: 'nuc-ci-2', kind: 'windows', ssh: 'x' }, { exec: async () => probe, ts: '2026-10-20T11:59:50.000Z' }); // 10s before NOW
  const app = createApp({ db, config: { repo: 'o/r', hostSampleIntervalS: 30 }, now: () => NOW });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/runners`);
    const hosts = (await res.json()).hosts;
    const byTs = Object.fromEntries(hosts.map((h) => [h.ts, h]));
    assert.equal(byTs['2026-10-20T11:59:50.000Z'].stale, false, '10s-old sample is within 3x30s intervals');
    assert.equal(byTs['2026-10-20T11:58:00.000Z'].stale, true, '120s-old sample is beyond 3x30s intervals');
  } finally { server.close(); }
});

test('/metrics exposes runner and host gauges in Prometheus text format', async () => {
  const db = openDb();
  seed(db);
  await collectHost(db, { name: 'windows-1', kind: 'windows', ssh: 'x' }, { exec: async () => { throw new Error('down'); } });
  await withServer(db, async (get) => {
    const res = await get('/metrics');
    assert.match(res.type, /text\/plain/);
    assert.match(res.body, /cidash_runner_busy\{runner="runner-1"\} 1/);
    assert.match(res.body, /cidash_host_up\{host="windows-1",target="host"\} 0/);
    assert.match(res.body, /cidash_runs_24h\{workflow="CI",conclusion="success"\} 1/);
  });
});

test('/api/runs applies the time window and only the window', async () => {
  const db = openDb();
  seed(db); // run 1 is created 2026-10-20T08:00 (4h before NOW)
  db.prepare(`INSERT INTO workflow_runs (id, repo, workflow_name, status, conclusion, created_at, html_url, fetched_at)
    VALUES (2, 'o/r', 'CI', 'completed', 'success', '2026-09-01T00:00:00Z', 'u', 'x')`).run();
  await withServer(db, async (get) => {
    assert.equal(JSON.parse((await get('/api/runs?range=24h')).body).total, 1, 'old run excluded by the window');
    assert.equal(JSON.parse((await get('/api/runs')).body).total, 2, 'no window means stored history');
  });
});
