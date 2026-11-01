import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createGithubClient } from './github/client.js';
import { createSync } from './github/sync.js';

const [command, arg] = process.argv.slice(2);
const config = loadConfig();
if (!config.repo) {
  console.error('GITHUB_REPO=owner/repo is required for sync and backfill');
  process.exit(2);
}
if (!config.token) {
  console.error('GITHUB_TOKEN is required for sync and backfill');
  process.exit(2);
}
const db = openDb(config.dbPath);
const gh = createGithubClient({ token: config.token });
const sync = createSync({ db, gh, repo: config.repo });

const report = (label, result) =>
  console.log(`${label}: jobs fetched ${result.fetched}${result.rateLimited ? ' (stopped at rate-limit floor; rerun later)' : ''}; ` +
    `api remaining ${gh.rate.remaining}`);

if (command === 'backfill') {
  const days = Number(arg || config.backfillDays);
  console.log(`backfilling ${days} days of ${config.repo} into ${config.dbPath}`);
  report('backfill', await sync.backfill(days));
} else if (command === 'sync') {
  report('sync', await sync.syncRecent());
} else {
  console.error('usage: node server/cli.js <backfill [days] | sync>');
  process.exit(2);
}
const counts = db.prepare(`SELECT (SELECT COUNT(*) FROM workflow_runs) AS runs, (SELECT COUNT(*) FROM jobs) AS jobs,
  (SELECT COUNT(*) FROM steps) AS steps`).get();
console.log(`db now holds ${counts.runs} runs, ${counts.jobs} jobs, ${counts.steps} steps`);
