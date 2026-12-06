import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as q from './metrics/queries.js';
import { latestSamples, sampleSeries } from './collectors/hosts.js';
import { getState } from './db.js';
import { renderPrometheus } from './metrics/prometheus.js';

const DAY = 86_400_000;
const PRESETS = { '24h': DAY, '7d': 7 * DAY, '14d': 14 * DAY, '30d': 30 * DAY, '90d': 90 * DAY, '180d': 180 * DAY, '365d': 365 * DAY };

/** `range=14d|all` or explicit `from`/`to` ISO strings. Returns [from, to) in ISO. */
export function parseRange(query, now = new Date()) {
  const to = query.to || new Date(now.getTime() + 1000).toISOString();
  if (query.from) return { from: query.from, to };
  const span = PRESETS[query.range || '14d'];
  if (query.range === 'all') return { from: '0000-01-01T00:00:00Z', to };
  return { from: new Date(now.getTime() - (span ?? PRESETS['14d'])).toISOString(), to };
}

export function createApp({ db, config = {}, now = () => new Date(), status = () => ({}), hostsConfig = {} }) {
  const app = express();
  const range = (req) => parseRange(req.query, now());
  const json = (handler) => (req, res) => res.json(handler(req));

  app.get('/api/health', json(() => ({
    ok: true,
    repo: config.repo ?? null,
    last_sync_at: getState(db, 'last_sync_at'),
    runs_cursor: getState(db, 'runs_cursor'),
    counts: db.prepare(`SELECT (SELECT COUNT(*) FROM workflow_runs) AS runs, (SELECT COUNT(*) FROM jobs) AS jobs,
      (SELECT COUNT(*) FROM steps) AS steps,
      (SELECT COUNT(*) FROM workflow_runs WHERE status = 'completed' AND conclusion IS NOT 'skipped'
         AND jobs_synced_attempt != run_attempt) AS runs_awaiting_jobs`).get(),
    ...status(),
  })));

  app.get('/api/filters', json(() => q.filterOptions(db)));
  app.get('/api/overview', json((req) => q.overview(db, range(req))));
  app.get('/api/workflows', json((req) => q.workflowStats(db, range(req))));
  app.get('/api/trend', json((req) => q.dailyTrend(db, range(req), req.query.workflow)));
  app.get('/api/jobs', json((req) => q.jobStats(db, range(req), req.query.workflow)));
  app.get('/api/steps', json((req) => q.stepStats(db, range(req), req.query.workflow, req.query.job)));
  app.get('/api/prs', json((req) => q.prIteration(db, range(req))));
  app.get('/api/retries', json((req) => q.retryWaste(db, range(req))));
  app.get('/api/compare', json((req) => q.compareWindows(db,
    { from: req.query.aFrom, to: req.query.aTo }, { from: req.query.bFrom, to: req.query.bTo })));

  app.get('/api/runners', json((req) => {
    const r = range(req);
    const github = db.prepare(`
      SELECT s.* FROM runner_state s JOIN (SELECT runner_id, MAX(ts) AS ts FROM runner_state GROUP BY runner_id) m
      ON m.runner_id = s.runner_id AND m.ts = s.ts ORDER BY s.name`).all()
      .map((row) => ({ ...row, busy: Boolean(row.busy), labels: JSON.parse(row.labels || '[]') }));
    return {
      github,
      hosts: latestSamples(db).map((row) => {
        const ageMs = now().getTime() - Date.parse(row.ts);
        const stale = ageMs > 3 * (config.hostSampleIntervalS ?? 30) * 1000;
        return { ...row, extra: row.extra ? JSON.parse(row.extra) : null, stale };
      }),
      utilization: q.runnerUtilization(db, r),
      queue_by_label: q.queueByLabel(db, r),
      runner_map: hostsConfig.runner_map ?? {},
    };
  }));

  app.get('/api/hosts/:host/:target/series', json((req) =>
    sampleSeries(db, req.params.host, req.params.target, range(req))));

  app.get('/api/runs', json((req) => {
    const { workflow, status: runStatus, conclusion, branch, pr, event } = req.query;
    const limit = Math.min(Number(req.query.limit) || 25, 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const window = (req.query.range || req.query.from) ? range(req) : {};
    return q.listRuns(db, { workflow, status: runStatus, conclusion, branch, pr, event, limit, offset, ...window });
  }));

  app.get('/api/runs/:id', (req, res) => {
    const detail = q.getRun(db, Number(req.params.id));
    if (!detail) return res.status(404).json({ error: 'run not found' });
    res.json(detail);
  });

  app.get('/metrics', (req, res) => {
    res.type('text/plain; version=0.0.4').send(renderPrometheus(db, now()));
  });

  const dist = resolve('dist');
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/(api|metrics)).*/, (req, res) => res.sendFile(resolve(dist, 'index.html')));
  }

  app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(`${req.method} ${req.url}:`, error.message);
    res.status(500).json({ error: error.message });
  });
  return app;
}
