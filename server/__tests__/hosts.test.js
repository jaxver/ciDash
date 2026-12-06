import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import {
  parseBytes, parseDockerOutput, parseWindowsOutput, collectHost, latestSamples, pruneOld,
  collectErrorSummary, stripEncodedCommand,
  DOCKER_COMMAND, windowsCommand,
} from '../collectors/hosts.js';

test('parseBytes handles docker SI and IEC units', () => {
  assert.equal(parseBytes('399.9MiB'), Math.round(399.9 * 1024 ** 2));
  assert.equal(parseBytes('8GiB'), 8 * 1024 ** 3);
  assert.equal(parseBytes('1.5kB'), 1500);
  assert.equal(parseBytes('0B'), 0);
  assert.equal(parseBytes('--'), null);
});

const DOCKER_OUT = [
  JSON.stringify({ Name: 'runner-1', CPUPerc: '12.50%', MemUsage: '108.1MiB / 8GiB', NetIO: '1.5kB / 3kB',
    BlockIO: '1MB / 2MB', PIDs: '14' }),
  JSON.stringify({ Name: 'sidecar', CPUPerc: '0.09%', MemUsage: '1.312GiB / 121.6GiB', NetIO: '0B / 0B', BlockIO: '0B / 0B', PIDs: '3' }),
  '@@INSPECT',
  '/runner-1|running|2|2026-10-19T08:00:00.1Z|example/runner:latest',
  '/runner-2|exited|7|2026-10-18T08:00:00.1Z|example/runner:latest',
].join('\n');

test('parseDockerOutput merges stats with inspect data and reports stopped containers', () => {
  const rows = parseDockerOutput(DOCKER_OUT);
  const byName = Object.fromEntries(rows.map((r) => [r.target, r]));

  assert.equal(byName['runner-1'].cpu_pct, 12.5);
  assert.equal(byName['runner-1'].restarts, 2);
  assert.equal(byName['runner-1'].state, 'running');
  assert.equal(byName['runner-1'].net_rx, 1500);
  assert.equal(byName['runner-1'].pids, 14);
  assert.equal(byName['runner-2'].state, 'exited', 'stopped container has no stats but is still reported');
  assert.equal(byName['runner-2'].cpu_pct, null);
  assert.equal(byName.sidecar.state, 'running', 'stats-only containers default to running');
});

test('parseWindowsOutput maps the PowerShell JSON to a host row', () => {
  const [row] = parseWindowsOutput(JSON.stringify({ cpu: 41, memUsed: 8e9, memTotal: 32e9, diskFree: 100e9,
    diskTotal: 500e9, workers: 1, listeners: 1, workerMem: 2e9, uptimeS: 3600 }));
  assert.equal(row.target, 'host');
  assert.equal(row.cpu_pct, 41);
  assert.equal(row.mem_limit, 32e9);
  assert.deepEqual(JSON.parse(row.extra), { disk_free: 100e9, disk_total: 500e9, workers: 1, listeners: 1,
    worker_mem: 2e9, uptime_s: 3600 });
});

test('windowsCommand wraps the script as a UTF-16LE EncodedCommand', () => {
  const command = windowsCommand('Write-Output 1');
  const encoded = command.split('-EncodedCommand ')[1];
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), 'Write-Output 1');
});

test('collectHost stores samples, and records an unreachable host instead of throwing', async () => {
  const db = openDb();
  const ts = '2026-10-20T12:00:00.000Z';
  const ok = await collectHost(db, { name: 'docker-1', kind: 'docker', ssh: 'a' }, {
    exec: async (alias, command) => { assert.equal(command, DOCKER_COMMAND); return DOCKER_OUT; }, ts });
  const down = await collectHost(db, { name: 'windows-1', kind: 'windows', ssh: 'b' }, {
    exec: async () => { throw new Error('ssh: timed out'); }, ts });

  assert.equal(ok.ok, true);
  assert.equal(down.ok, false);
  const latest = latestSamples(db);
  assert.equal(latest.length, 4);
  const win = latest.find((r) => r.host === 'windows-1');
  assert.equal(win.state, 'unreachable');
  assert.match(JSON.parse(win.extra).error, /timed out/);
});

test('latestSamples returns only the newest sample per target; pruneOld drops history', async () => {
  const db = openDb();
  const exec = async () => DOCKER_OUT;
  const host = { name: 'docker-1', kind: 'docker', ssh: 'a' };
  await collectHost(db, host, { exec, ts: '2026-09-01T00:00:00.000Z' });
  await collectHost(db, host, { exec, ts: '2026-10-20T00:00:00.000Z' });

  assert.ok(latestSamples(db).every((r) => r.ts === '2026-10-20T00:00:00.000Z'));
  pruneOld(db, '2026-10-01T00:00:00.000Z');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM host_samples WHERE ts < '2026-10-01'").get().n, 0);
});

test('stripEncodedCommand collapses the base64 payload in ssh errors', () => {
  const blob = Buffer.from('big script', 'utf16le').toString('base64');
  const message = `Command failed: ssh -F cfg -o BatchMode=yes host powershell -NoProfile -NonInteractive -EncodedCommand ${blob}`;
  const stripped = stripEncodedCommand(message);
  assert.equal(stripped, 'Command failed: ssh -F cfg -o BatchMode=yes host powershell -NoProfile -NonInteractive -EncodedCommand <stripped>');
  assert.ok(stripped.length < 200, 'no multi-KB blob survives');
});

test('collectErrorSummary joins failed hosts and clears when all succeed', () => {
  assert.equal(collectErrorSummary([{ host: 'a', ok: true, error: null }]), null);
  assert.equal(collectErrorSummary([
    { host: 'a', ok: true, error: null },
    { host: 'b', ok: false, error: 'ssh: timed out' },
    { host: 'c', ok: false, error: 'connection refused' },
  ]), 'b: ssh: timed out; c: connection refused');
});
