import { existsSync, readFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { openDb, getState } from './db.js';
import { createGithubClient } from './github/client.js';
import { createSync } from './github/sync.js';
import { collectAll, collectErrorSummary, sshExec, pruneOld } from './collectors/hosts.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const status = { sync: { running: false, last_error: null }, hosts: { last_error: null } };

const hostsConfig = existsSync(config.hostsFile) ? JSON.parse(readFileSync(config.hostsFile, 'utf8')) : {};
const hosts = hostsConfig.hosts ?? [];
const sshConfig = process.env.SSH_CONFIG || undefined;

/** Run `task` every `intervalS`, never overlapping itself; errors are recorded, not fatal. */
function every(intervalS, name, task, onDone) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await task(); onDone?.(null); } catch (error) { console.error(`${name}:`, error.message); onDone?.(error); }
    finally { running = false; }
  };
  tick();
  return setInterval(tick, intervalS * 1000);
}

if (config.token) {
  if (!config.repo) throw new Error('GITHUB_REPO=owner/repo is required when GITHUB_TOKEN is set');
  const sync = createSync({ db, gh: createGithubClient({ token: config.token }), repo: config.repo });
  every(config.syncIntervalS, 'github-sync', async () => {
    status.sync.running = true;
    try {
      if (!getState(db, 'runs_cursor')) {
        console.log(`first start: backfilling ${config.backfillDays} days`);
        await sync.backfill(config.backfillDays);
      } else {
        await sync.syncRecent();
      }
    } finally { status.sync.running = false; }
  }, (error) => { status.sync.last_error = error?.message ?? null; });
} else {
  console.warn('GITHUB_TOKEN not set: serving stored history only, no GitHub sync');
}

if (hosts.length) {
  every(config.hostSampleIntervalS, 'host-collect', async () => {
    const results = await collectAll(db, hosts, { exec: (alias, command) => sshExec(alias, command, { sshConfig }) });
    status.hosts.last_error = collectErrorSummary(results);
  }, (error) => { status.hosts.last_error = error?.message ?? null; });
  setInterval(() => pruneOld(db, new Date(Date.now() - 90 * 86_400_000).toISOString()), 6 * 3600_000);
}

createApp({ db, config, status: () => status, hostsConfig }).listen(config.port, '0.0.0.0', () =>
  console.log(`ciDash listening on :${config.port} (repo ${config.repo}, ${hosts.length} hosts)`));
