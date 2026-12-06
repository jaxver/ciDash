import { execFile } from 'node:child_process';

/**
 * Collect runner-host health over SSH.
 *  - kind "docker":  `docker stats` + `docker inspect` per container (restarts, state)
 *  - kind "windows": a PowerShell probe (CPU, memory, disk, Runner.Worker/Listener presence)
 * Failures are stored as an "unreachable" sample so the dashboard shows the outage.
 */

const UNITS = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4 };

export function parseBytes(text) {
  const match = String(text ?? '').trim().match(/^([\d.]+)\s*([A-Za-z]+)$/);
  if (!match) return null;
  const unit = UNITS[match[2].toUpperCase()];
  return unit ? Math.round(Number(match[1]) * unit) : null;
}

const pair = (text) => String(text ?? '').split('/').map((part) => parseBytes(part));
const percent = (text) => {
  const value = parseFloat(String(text ?? '').replace('%', ''));
  return Number.isFinite(value) ? value : null;
};

export const DOCKER_COMMAND =
  "docker stats --no-stream --format '{{json .}}'; echo '@@INSPECT'; " +
  "docker inspect -f '{{.Name}}|{{.State.Status}}|{{.RestartCount}}|{{.State.StartedAt}}|{{.Config.Image}}' $(docker ps -aq) 2>/dev/null";

const blank = { state: null, cpu_pct: null, mem_bytes: null, mem_limit: null, net_rx: null, net_tx: null,
  block_read: null, block_write: null, pids: null, restarts: null, extra: null };

export function parseDockerOutput(output) {
  const [statsPart, inspectPart = ''] = output.split('@@INSPECT');
  const containers = new Map();
  for (const line of statsPart.split('\n').map((l) => l.trim()).filter(Boolean)) {
    let stat;
    try { stat = JSON.parse(line); } catch { continue; }
    const [mem, limit] = pair(stat.MemUsage);
    const [rx, tx] = pair(stat.NetIO);
    const [read, write] = pair(stat.BlockIO);
    containers.set(stat.Name, { ...blank, target: stat.Name, kind: 'container', state: 'running',
      cpu_pct: percent(stat.CPUPerc), mem_bytes: mem, mem_limit: limit, net_rx: rx, net_tx: tx,
      block_read: read, block_write: write, pids: Number.isFinite(Number(stat.PIDs)) ? Number(stat.PIDs) : null });
  }
  for (const line of inspectPart.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [rawName, state, restarts, startedAt, image] = line.split('|');
    const name = rawName.replace(/^\//, '');
    const row = containers.get(name) ?? { ...blank, target: name, kind: 'container' };
    row.state = state;
    row.restarts = Number(restarts);
    row.extra = JSON.stringify({ image, started_at: startedAt });
    containers.set(name, row);
  }
  return [...containers.values()];
}

const WINDOWS_SCRIPT = `
$os = Get-CimInstance Win32_OperatingSystem
$cpu = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
$disk = Get-PSDrive C
$w = @(Get-Process Runner.Worker -ErrorAction SilentlyContinue)
$l = @(Get-Process Runner.Listener -ErrorAction SilentlyContinue)
[pscustomobject]@{
  cpu = $cpu
  memUsed = ($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) * 1KB
  memTotal = $os.TotalVisibleMemorySize * 1KB
  diskFree = $disk.Free
  diskTotal = $disk.Used + $disk.Free
  workers = $w.Count
  listeners = $l.Count
  workerMem = ($w | Measure-Object WorkingSet64 -Sum).Sum
  uptimeS = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds
} | ConvertTo-Json -Compress`;

/** Encode as UTF-16LE base64 so no shell quoting is involved over SSH. */
export const windowsCommand = (script = WINDOWS_SCRIPT) =>
  `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;

export function parseWindowsOutput(output) {
  const data = JSON.parse(output.trim().split('\n').filter((l) => l.trim().startsWith('{')).at(-1));
  return [{ ...blank, target: 'host', kind: 'windows', state: 'online', cpu_pct: data.cpu ?? null,
    mem_bytes: data.memUsed ?? null, mem_limit: data.memTotal ?? null,
    extra: JSON.stringify({ disk_free: data.diskFree, disk_total: data.diskTotal, workers: data.workers,
      listeners: data.listeners, worker_mem: data.workerMem ?? 0, uptime_s: data.uptimeS }) }];
}

/** Collapse `-EncodedCommand <base64>` payloads so stored errors stay short. */
export const stripEncodedCommand = (message) =>
  String(message).replace(/(-EncodedCommand\s+)[A-Za-z0-9+/=]+/g, '$1<stripped>');

export function sshExec(alias, command, { sshConfig, timeoutMs = 25_000 } = {}) {
  const args = [...(sshConfig ? ['-F', sshConfig] : []), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', alias, command];
  return new Promise((resolve, reject) => {
    execFile('ssh', args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stripEncodedCommand(`${error.message.split('\n')[0]} ${String(stderr).trim().slice(0, 160)}`.trim())));
      else resolve(stdout);
    });
  });
}

const INSERT = `INSERT OR REPLACE INTO host_samples (ts, host, target, kind, state, cpu_pct, mem_bytes, mem_limit, net_rx,
  net_tx, block_read, block_write, pids, restarts, extra)
  VALUES (@ts, @host, @target, @kind, @state, @cpu_pct, @mem_bytes, @mem_limit, @net_rx, @net_tx, @block_read,
  @block_write, @pids, @restarts, @extra)`;

export async function collectHost(db, host, { exec, ts = new Date().toISOString() }) {
  let rows;
  let error = null;
  try {
    if (host.kind === 'docker') rows = parseDockerOutput(await exec(host.ssh, DOCKER_COMMAND));
    else if (host.kind === 'windows') rows = parseWindowsOutput(await exec(host.ssh, windowsCommand()));
    else throw new Error(`unknown host kind ${host.kind}`);
  } catch (caught) {
    error = caught;
    rows = [{ ...blank, target: 'host', kind: host.kind, state: 'unreachable', extra: JSON.stringify({ error: String(caught.message) }) }];
  }
  const stmt = db.prepare(INSERT);
  for (const row of rows) stmt.run({ ...blank, ...row, ts, host: host.name });
  return { ok: !error, samples: rows.length, error: error?.message ?? null };
}

export async function collectAll(db, hosts, options) {
  return Promise.all(hosts.map((host) => collectHost(db, host, options).then((r) => ({ host: host.name, ...r }))));
}

/** `collectAll` never throws (failures become unreachable rows), so its result is the only error signal. */
export function collectErrorSummary(results) {
  const failed = results.filter((r) => !r.ok);
  return failed.length ? failed.map((r) => `${r.host}: ${r.error}`).join('; ') : null;
}

/** Newest sample per (host, target). */
export function latestSamples(db) {
  return db.prepare(`
    SELECT s.* FROM host_samples s
    JOIN (SELECT host, target, MAX(ts) AS ts FROM host_samples GROUP BY host, target) m
      ON m.host = s.host AND m.target = s.target AND m.ts = s.ts
    ORDER BY s.host, s.target`).all();
}

export function sampleSeries(db, host, target, { from, to }) {
  return db.prepare(`SELECT ts, state, cpu_pct, mem_bytes, mem_limit, restarts, pids FROM host_samples
    WHERE host = ? AND target = ? AND ts >= ? AND ts < ? ORDER BY ts`).all(host, target, from, to);
}

export function pruneOld(db, beforeIso) {
  db.prepare('DELETE FROM host_samples WHERE ts < ?').run(beforeIso);
  db.prepare('DELETE FROM runner_state WHERE ts < ?').run(beforeIso);
}
