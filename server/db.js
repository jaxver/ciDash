import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Fact tables are keyed by GitHub ids and written with upserts, so re-syncing a
 * window is idempotent and history is never re-polled once a run is completed.
 *
 * Times are ISO-8601 UTC strings (sortable, directly comparable). Durations are
 * stored in seconds, derived at ingest so queries stay plain SQL.
 */
export const MIGRATIONS = [
  `
  CREATE TABLE workflow_runs (
    id                  INTEGER PRIMARY KEY,
    repo                TEXT NOT NULL,
    workflow_id         INTEGER,
    workflow_name       TEXT NOT NULL,
    workflow_path       TEXT,
    run_number          INTEGER,
    run_attempt         INTEGER NOT NULL DEFAULT 1,
    event               TEXT,
    status              TEXT NOT NULL,
    conclusion          TEXT,
    head_branch         TEXT,
    head_sha            TEXT,
    title               TEXT,
    actor               TEXT,
    created_at          TEXT NOT NULL,
    run_started_at      TEXT,
    updated_at          TEXT,
    html_url            TEXT NOT NULL,
    duration_s          REAL,
    jobs_synced_attempt INTEGER NOT NULL DEFAULT 0,
    fetched_at          TEXT NOT NULL
  );
  CREATE INDEX idx_runs_created   ON workflow_runs(created_at);
  CREATE INDEX idx_runs_workflow  ON workflow_runs(workflow_name, created_at);
  CREATE INDEX idx_runs_status    ON workflow_runs(status);
  CREATE INDEX idx_runs_sha       ON workflow_runs(head_sha);

  CREATE TABLE run_prs (
    run_id    INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    pr_number INTEGER NOT NULL,
    PRIMARY KEY (run_id, pr_number)
  );
  CREATE INDEX idx_run_prs_pr ON run_prs(pr_number);

  CREATE TABLE jobs (
    id           INTEGER PRIMARY KEY,
    run_id       INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    run_attempt  INTEGER NOT NULL DEFAULT 1,
    name         TEXT NOT NULL,
    status       TEXT NOT NULL,
    conclusion   TEXT,
    created_at   TEXT,
    started_at   TEXT,
    completed_at TEXT,
    runner_id    INTEGER,
    runner_name  TEXT,
    runner_group TEXT,
    labels       TEXT,
    html_url     TEXT,
    queue_s      REAL,
    exec_s       REAL
  );
  CREATE INDEX idx_jobs_run    ON jobs(run_id);
  CREATE INDEX idx_jobs_runner ON jobs(runner_name, started_at);
  CREATE INDEX idx_jobs_name   ON jobs(name, started_at);

  CREATE TABLE steps (
    job_id       INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    number       INTEGER NOT NULL,
    name         TEXT NOT NULL,
    status       TEXT NOT NULL,
    conclusion   TEXT,
    started_at   TEXT,
    completed_at TEXT,
    duration_s   REAL,
    PRIMARY KEY (job_id, number)
  );

  CREATE TABLE runner_state (
    ts        TEXT NOT NULL,
    runner_id INTEGER NOT NULL,
    name      TEXT NOT NULL,
    os        TEXT,
    status    TEXT NOT NULL,
    busy      INTEGER NOT NULL,
    labels    TEXT,
    PRIMARY KEY (ts, runner_id)
  );

  CREATE TABLE host_samples (
    ts           TEXT NOT NULL,
    host         TEXT NOT NULL,
    target       TEXT NOT NULL,
    kind         TEXT NOT NULL,
    state        TEXT,
    cpu_pct      REAL,
    mem_bytes    REAL,
    mem_limit    REAL,
    net_rx       REAL,
    net_tx       REAL,
    block_read   REAL,
    block_write  REAL,
    pids         INTEGER,
    restarts     INTEGER,
    extra        TEXT,
    PRIMARY KEY (ts, host, target)
  );
  CREATE INDEX idx_samples_target ON host_samples(host, target, ts);

  CREATE TABLE sync_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE pulls (
    number      INTEGER PRIMARY KEY,
    title       TEXT,
    state       TEXT,
    author      TEXT,
    head_branch TEXT NOT NULL,
    head_sha    TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT,
    closed_at   TEXT,
    merged_at   TEXT,
    html_url    TEXT
  );
  CREATE INDEX idx_pulls_branch ON pulls(head_branch, created_at);

  -- Repair rows written before durations were job-derived: wall time = last job completion - run start.
  UPDATE workflow_runs SET duration_s = (
    SELECT CASE WHEN MIN(j.started_at) IS NOT NULL AND MAX(j.completed_at) IS NOT NULL
      THEN ROUND((julianday(MAX(j.completed_at)) - julianday(workflow_runs.run_started_at)) * 86400.0) END
    FROM jobs j WHERE j.run_id = workflow_runs.id AND j.run_attempt = workflow_runs.run_attempt)
  WHERE status = 'completed' AND jobs_synced_attempt = run_attempt;
  `,
  `
  -- Skipped jobs carry bogus timestamps and never-picked-up jobs have no runner: neither has queue/exec time.
  UPDATE jobs SET queue_s = NULL, exec_s = NULL
    WHERE runner_name IS NULL OR conclusion = 'skipped' OR exec_s < 0 OR queue_s < 0;
  UPDATE workflow_runs SET duration_s = (
    SELECT CASE WHEN MIN(j.started_at) IS NOT NULL AND MAX(j.completed_at) IS NOT NULL
      THEN ROUND((julianday(MAX(j.completed_at)) - julianday(workflow_runs.run_started_at)) * 86400.0) END
    FROM jobs j WHERE j.run_id = workflow_runs.id AND j.run_attempt = workflow_runs.run_attempt
      AND j.runner_name IS NOT NULL AND j.conclusion IS NOT 'skipped')
  WHERE status = 'completed' AND jobs_synced_attempt = run_attempt;
  `,
];

export function migrate(db) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

/** Run fn inside a transaction; rolls back on throw. */
export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getState(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setState(db, key, value) {
  db.prepare(
    'INSERT INTO sync_state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, String(value));
}
