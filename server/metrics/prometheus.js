import { latestSamples } from '../collectors/hosts.js';
import { median } from './stats.js';

const esc = (value) => String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (obj) => `{${Object.entries(obj).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}`;

/** Prometheus text exposition of current runner/host state and the last 24h of CI results. */
export function renderPrometheus(db, now = new Date()) {
  const lines = [];
  const gauge = (name, help, rows) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [lbl, value] of rows) if (value !== null && value !== undefined && Number.isFinite(Number(value))) lines.push(`${name}${labels(lbl)} ${Number(value)}`);
  };

  const runners = db.prepare(`
    SELECT s.* FROM runner_state s JOIN (SELECT runner_id, MAX(ts) AS ts FROM runner_state GROUP BY runner_id) m
    ON m.runner_id = s.runner_id AND m.ts = s.ts`).all();
  gauge('cidash_runner_online', 'GitHub runner online (1) or offline (0)', runners.map((r) => [{ runner: r.name }, r.status === 'online' ? 1 : 0]));
  gauge('cidash_runner_busy', 'GitHub runner currently executing a job', runners.map((r) => [{ runner: r.name }, r.busy]));

  const samples = latestSamples(db);
  const rows = (field) => samples.map((s) => [{ host: s.host, target: s.target }, s[field]]);
  gauge('cidash_host_up', 'Host/container reachable and running', samples.map((s) => [{ host: s.host, target: s.target }, ['running', 'online'].includes(s.state) ? 1 : 0]));
  gauge('cidash_host_cpu_percent', 'CPU percent', rows('cpu_pct'));
  gauge('cidash_host_memory_bytes', 'Memory in use', rows('mem_bytes'));
  gauge('cidash_container_restarts', 'Container restart count', rows('restarts'));

  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const recent = db.prepare(`SELECT workflow_name, conclusion, duration_s FROM workflow_runs
    WHERE created_at >= ? AND status = 'completed' AND conclusion IS NOT 'skipped'`).all(since);
  const byKey = new Map();
  for (const run of recent) {
    const key = `${run.workflow_name}\u0000${run.conclusion}`;
    byKey.set(key, (byKey.get(key) ?? 0) + 1);
  }
  gauge('cidash_runs_24h', 'Completed runs in the last 24h', [...byKey].map(([key, n]) => {
    const [workflow, conclusion] = key.split('\u0000');
    return [{ workflow, conclusion }, n];
  }));
  const durations = new Map();
  for (const run of recent) if (run.duration_s !== null) durations.set(run.workflow_name, [...(durations.get(run.workflow_name) ?? []), run.duration_s]);
  gauge('cidash_run_duration_median_seconds_24h', 'Median run wall time, last 24h', [...durations].map(([workflow, v]) => [{ workflow }, median(v)]));
  const queue = db.prepare(`SELECT queue_s FROM jobs WHERE started_at >= ? AND queue_s IS NOT NULL`).all(since).map((r) => r.queue_s);
  gauge('cidash_job_queue_median_seconds_24h', 'Median job queue wait, last 24h', [[{}, median(queue)]]);
  return `${lines.join('\n')}\n`;
}
