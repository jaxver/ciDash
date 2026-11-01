import { getState, setState, transaction } from '../db.js';

const PAGE = 100;
const API_RESULT_CAP = 1000; // GitHub never returns more than 1000 results per list query
const HOUR_MS = 3_600_000;

const seconds = (from, to) => {
  if (!from || !to) return null;
  const value = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(value) ? value : null;
};
const nonNegative = (value) => (value !== null && value >= 0 ? value : null);
/**
 * Only jobs a runner actually executed have meaningful times. GitHub stamps skipped jobs with bogus timestamps
 * (completed_at hours before started_at) and jobs cancelled while queued never reached a runner.
 */
const ranToRunner = (job) => Boolean(job.runner_name) && job.conclusion !== 'skipped';
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Incremental GitHub Actions ingest into the SQLite fact tables.
 * `gh` is any object with `get(path)` and a `rate` ({ remaining }) property.
 */
export function createSync({ db, gh, repo, now = () => new Date(), rateFloor = 150, concurrency = 4 }) {
  const upsertRunStmt = db.prepare(`
    INSERT INTO workflow_runs (id, repo, workflow_id, workflow_name, workflow_path, run_number, run_attempt, event,
      status, conclusion, head_branch, head_sha, title, actor, created_at, run_started_at, updated_at, html_url,
      duration_s, fetched_at)
    VALUES (@id, @repo, @workflow_id, @workflow_name, @workflow_path, @run_number, @run_attempt, @event,
      @status, @conclusion, @head_branch, @head_sha, @title, @actor, @created_at, @run_started_at, @updated_at,
      @html_url, @duration_s, @fetched_at)
    ON CONFLICT(id) DO UPDATE SET
      run_attempt = excluded.run_attempt, status = excluded.status, conclusion = excluded.conclusion,
      title = excluded.title, run_started_at = excluded.run_started_at, updated_at = excluded.updated_at,
      duration_s = CASE WHEN workflow_runs.jobs_synced_attempt = excluded.run_attempt
        THEN workflow_runs.duration_s ELSE excluded.duration_s END, fetched_at = excluded.fetched_at`);
  const upsertPrStmt = db.prepare('INSERT OR IGNORE INTO run_prs(run_id, pr_number) VALUES(?, ?)');
  const upsertJobStmt = db.prepare(`
    INSERT INTO jobs (id, run_id, run_attempt, name, status, conclusion, created_at, started_at, completed_at,
      runner_id, runner_name, runner_group, labels, html_url, queue_s, exec_s)
    VALUES (@id, @run_id, @run_attempt, @name, @status, @conclusion, @created_at, @started_at, @completed_at,
      @runner_id, @runner_name, @runner_group, @labels, @html_url, @queue_s, @exec_s)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status, conclusion = excluded.conclusion, started_at = excluded.started_at,
      completed_at = excluded.completed_at, runner_id = excluded.runner_id, runner_name = excluded.runner_name,
      runner_group = excluded.runner_group, queue_s = excluded.queue_s, exec_s = excluded.exec_s`);
  const upsertStepStmt = db.prepare(`
    INSERT INTO steps (job_id, number, name, status, conclusion, started_at, completed_at, duration_s)
    VALUES (@job_id, @number, @name, @status, @conclusion, @started_at, @completed_at, @duration_s)
    ON CONFLICT(job_id, number) DO UPDATE SET
      name = excluded.name, status = excluded.status, conclusion = excluded.conclusion,
      started_at = excluded.started_at, completed_at = excluded.completed_at, duration_s = excluded.duration_s`);

  function storeRun(run) {
    upsertRunStmt.run({
      id: run.id,
      repo,
      workflow_id: run.workflow_id ?? null,
      workflow_name: run.name || run.path || 'unknown',
      workflow_path: run.path ?? null,
      run_number: run.run_number ?? null,
      run_attempt: run.run_attempt ?? 1,
      event: run.event ?? null,
      status: run.status,
      conclusion: run.conclusion ?? null,
      head_branch: run.head_branch ?? null,
      head_sha: run.head_sha ?? null,
      title: run.display_title ?? run.head_commit?.message?.split('\n')[0] ?? null,
      actor: run.actor?.login ?? run.triggering_actor?.login ?? null,
      created_at: run.created_at,
      run_started_at: run.run_started_at ?? null,
      updated_at: run.updated_at ?? null,
      html_url: run.html_url,
      duration_s: run.status === 'completed' && run.conclusion !== 'skipped' ? seconds(run.run_started_at, run.updated_at) : null,
      fetched_at: now().toISOString(),
    });
    for (const pr of run.pull_requests ?? []) if (pr.number) upsertPrStmt.run(run.id, pr.number);
  }

  /** One paginated list query for a single created-range; assumes <= 1000 results. */
  async function fetchRange(from, to) {
    const runs = [];
    let total = 0;
    for (let page = 1; page <= API_RESULT_CAP / PAGE; page++) {
      const query = `created=${encodeURIComponent(`${from}..${to}`)}&per_page=${PAGE}&page=${page}`;
      const payload = await gh.get(`repos/${repo}/actions/runs?${query}`);
      total = payload.total_count ?? 0;
      runs.push(...(payload.workflow_runs ?? []));
      if (total <= API_RESULT_CAP && total <= runs.length) break;
      if ((payload.workflow_runs ?? []).length < PAGE) break;
      if (total > API_RESULT_CAP) break; // caller bisects instead of paging an incomplete set
    }
    return { total, runs };
  }

  /** Fetch every run created in [from, to]; bisects the range when it exceeds the API cap. */
  async function syncSlice(from, to) {
    const { total, runs } = await fetchRange(from, to);
    if (total > API_RESULT_CAP && Date.parse(from) < Date.parse(to)) {
      const mid = Math.floor((Date.parse(from) + Date.parse(to)) / 2000) * 1000;
      return (await syncSlice(from, iso(mid))) + (await syncSlice(iso(mid + 1000), to));
    }
    transaction(db, () => runs.forEach(storeRun));
    return runs.length;
  }

  /** Per-UTC-day slices from `days` ago up to now. */
  async function syncWindow(fromMs, toMs) {
    let stored = 0;
    const dayMs = 24 * HOUR_MS;
    for (let start = Math.floor(fromMs / dayMs) * dayMs; start <= toMs; start += dayMs) {
      const end = Math.min(start + dayMs - 1000, toMs);
      stored += await syncSlice(iso(Math.max(start, fromMs)), iso(end));
    }
    return stored;
  }

  /** Re-fetch runs that were not completed when last seen. */
  async function refreshPending(limit = 200) {
    const pending = db.prepare("SELECT id FROM workflow_runs WHERE status != 'completed' ORDER BY id DESC LIMIT ?").all(limit);
    let refreshed = 0;
    for (const { id } of pending) {
      if (gh.rate.remaining < rateFloor) break;
      try {
        storeRun(await gh.get(`repos/${repo}/actions/runs/${id}`));
        refreshed++;
      } catch (error) {
        if (error.status !== 404) throw error;
        db.prepare("UPDATE workflow_runs SET status = 'completed', conclusion = 'unknown' WHERE id = ?").run(id);
      }
    }
    return refreshed;
  }

  function storeJobs(runId, jobs) {
    transaction(db, () => {
      for (const item of jobs) {
        upsertJobStmt.run({
          id: item.id,
          run_id: runId,
          run_attempt: item.run_attempt ?? 1,
          name: item.name,
          status: item.status,
          conclusion: item.conclusion ?? null,
          created_at: item.created_at ?? null,
          started_at: item.started_at ?? null,
          completed_at: item.completed_at ?? null,
          runner_id: item.runner_id ?? null,
          runner_name: item.runner_name ?? null,
          runner_group: item.runner_group_name ?? null,
          labels: JSON.stringify(item.labels ?? []),
          html_url: item.html_url ?? null,
          queue_s: ranToRunner(item) ? nonNegative(seconds(item.created_at, item.started_at)) : null,
          exec_s: ranToRunner(item) && item.status === 'completed' ? nonNegative(seconds(item.started_at, item.completed_at)) : null,
        });
        for (const step of item.steps ?? []) {
          upsertStepStmt.run({
            job_id: item.id,
            number: step.number,
            name: step.name,
            status: step.status,
            conclusion: step.conclusion ?? null,
            started_at: step.started_at ?? null,
            completed_at: step.completed_at ?? null,
            duration_s: seconds(step.started_at, step.completed_at),
          });
        }
      }
    });
  }

  /**
   * Wall time = last job completion minus run start. updated_at is not usable: it moves on later events, and runs
   * that never started a job (superseded while pending) would otherwise report hours of "runtime".
   */
  function jobDerivedDuration(runId, attempt) {
    const { started_at: runStart } = db.prepare('SELECT run_started_at AS started_at FROM workflow_runs WHERE id = ?').get(runId);
    const agg = db.prepare(`SELECT MIN(started_at) AS first_start, MAX(completed_at) AS last_end FROM jobs
      WHERE run_id = ? AND run_attempt = ? AND runner_name IS NOT NULL AND conclusion IS NOT 'skipped'`).get(runId, attempt);
    return agg.first_start && agg.last_end ? seconds(runStart, agg.last_end) : null;
  }

  async function fetchAllJobs(runId) {
    const jobs = [];
    for (let page = 1; ; page++) {
      const payload = await gh.get(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=${PAGE}&page=${page}`);
      jobs.push(...(payload.jobs ?? []));
      if ((payload.jobs ?? []).length < PAGE || jobs.length >= (payload.total_count ?? 0)) return jobs;
    }
  }

  /**
   * Fetch jobs/steps for runs that need them: completed runs whose latest attempt is not yet
   * stored (skipped runs have no useful jobs) and every in-progress run (live view).
   */
  async function syncJobs() {
    const todo = db.prepare(`
      SELECT id, run_attempt, status FROM workflow_runs
      WHERE (status = 'completed' AND conclusion IS NOT 'skipped' AND jobs_synced_attempt != run_attempt)
         OR status IN ('in_progress', 'queued', 'waiting', 'pending', 'requested')
      ORDER BY created_at DESC`).all();
    const result = { fetched: 0, rateLimited: false };
    let index = 0;
    const worker = async () => {
      while (index < todo.length) {
        if (gh.rate.remaining < rateFloor) { result.rateLimited = true; return; }
        const run = todo[index++];
        const jobs = await fetchAllJobs(run.id);
        storeJobs(run.id, jobs);
        if (run.status === 'completed') {
          db.prepare('UPDATE workflow_runs SET jobs_synced_attempt = ?, duration_s = ? WHERE id = ?')
            .run(run.run_attempt, jobDerivedDuration(run.id, run.run_attempt), run.id);
        }
        result.fetched++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
    return result;
  }

  /** Store PRs updated since `sinceIso` (newest first, stops at the first older page). */
  async function syncPulls(sinceIso) {
    const stmt = db.prepare(`
      INSERT INTO pulls (number, title, state, author, head_branch, head_sha, created_at, updated_at, closed_at, merged_at, html_url)
      VALUES (@number, @title, @state, @author, @head_branch, @head_sha, @created_at, @updated_at, @closed_at, @merged_at, @html_url)
      ON CONFLICT(number) DO UPDATE SET title = excluded.title, state = excluded.state, head_sha = excluded.head_sha,
        updated_at = excluded.updated_at, closed_at = excluded.closed_at, merged_at = excluded.merged_at`);
    let stored = 0;
    for (let page = 1; page <= 30; page++) {
      const items = await gh.get(`repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`);
      transaction(db, () => {
        for (const item of items) {
          stmt.run({ number: item.number, title: item.title ?? null, state: item.state ?? null, author: item.user?.login ?? null,
            head_branch: item.head?.ref ?? '', head_sha: item.head?.sha ?? null, created_at: item.created_at,
            updated_at: item.updated_at ?? null, closed_at: item.closed_at ?? null, merged_at: item.merged_at ?? null,
            html_url: item.html_url ?? null });
          stored++;
        }
      });
      if (items.length < PAGE || (items.at(-1)?.updated_at ?? '') < sinceIso) break;
    }
    return stored;
  }

  /**
   * GitHub leaves run.pull_requests empty for most pull_request runs, so attribute by branch: a run belongs to the
   * PR whose head branch it ran on, within that PR's lifetime (plus a day of slack for trailing runs).
   */
  function attributeRuns() {
    db.exec(`
      INSERT OR IGNORE INTO run_prs (run_id, pr_number)
      SELECT r.id, p.number FROM workflow_runs r
      JOIN pulls p ON p.head_branch = r.head_branch AND r.created_at >= p.created_at
        AND (p.closed_at IS NULL OR r.created_at <= strftime('%Y-%m-%dT%H:%M:%SZ', p.closed_at, '+1 day'))
      WHERE r.head_branch != '' AND r.event != 'push'
        AND NOT EXISTS (SELECT 1 FROM run_prs x WHERE x.run_id = r.id)`);
  }

  async function syncRunners() {
    const payload = await gh.get(`repos/${repo}/actions/runners?per_page=100`);
    const ts = now().toISOString();
    const stmt = db.prepare('INSERT OR REPLACE INTO runner_state(ts, runner_id, name, os, status, busy, labels) VALUES(?,?,?,?,?,?,?)');
    transaction(db, () => {
      for (const runner of payload.runners ?? []) {
        stmt.run(ts, runner.id, runner.name, runner.os ?? null, runner.status, runner.busy ? 1 : 0,
          JSON.stringify((runner.labels ?? []).map((label) => label.name)));
      }
    });
    return (payload.runners ?? []).length;
  }

  /** One-time (re-runnable) history load for the last `days` days. */
  async function backfill(days) {
    const current = now();
    const dayMs = 24 * HOUR_MS;
    const firstDay = Math.floor((current.getTime() - days * dayMs) / dayMs) * dayMs; // whole UTC days
    await syncWindow(firstDay, current.getTime());
    setState(db, 'runs_cursor', current.toISOString());
    await refreshPending();
    await syncPulls(new Date(firstDay).toISOString());
    attributeRuns();
    const jobs = await syncJobs();
    await syncRunners();
    return jobs;
  }

  /** Cheap poll: new runs since the cursor (1h overlap), pending refresh, jobs, runners. */
  async function syncRecent() {
    const current = now();
    const cursor = getState(db, 'runs_cursor');
    const from = cursor ? Date.parse(cursor) - HOUR_MS : current.getTime() - 2 * 24 * HOUR_MS;
    await syncWindow(from, current.getTime());
    setState(db, 'runs_cursor', current.toISOString());
    await refreshPending();
    await syncPulls(new Date(from).toISOString());
    attributeRuns();
    const jobs = await syncJobs();
    await syncRunners();
    setState(db, 'last_sync_at', current.toISOString());
    return jobs;
  }

  return { syncSlice, syncWindow, refreshPending, syncJobs, syncRunners, syncPulls, attributeRuns, backfill, syncRecent, storeRun };
}
