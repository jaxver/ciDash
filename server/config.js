import { readFileSync, existsSync } from 'node:fs';

/** Load KEY=VALUE pairs from a .env file into process.env (without overriding real env). */
function loadDotenv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

export function loadConfig(env = process.env) {
  if (env === process.env) loadDotenv('.env');
  return {
    token: env.GITHUB_TOKEN || '',
    repo: env.GITHUB_REPO || null,
    dbPath: env.DB_PATH || 'data/cidash.db',
    port: Number(env.PORT || 8787),
    syncIntervalS: Number(env.SYNC_INTERVAL_S || 60),
    hostSampleIntervalS: Number(env.HOST_SAMPLE_INTERVAL_S || 30),
    hostsFile: env.HOSTS_FILE || 'config/hosts.json',
    backfillDays: Number(env.BACKFILL_DAYS || 14),
  };
}
