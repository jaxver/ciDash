export function fmtDur(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

export const fmtMin = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined ? '–' : `${(seconds / 60).toFixed(1)}`;

export const fmtHours = (seconds: number) => `${(seconds / 3600).toFixed(1)}h`;

export const fmtPct = (fraction: number | null | undefined, digits = 0) =>
  fraction === null || fraction === undefined ? '–' : `${(fraction * 100).toFixed(digits)}%`;

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '–';
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.floor(minutes)}m ago`;
  const hours = minutes / 60;
  if (hours < 48) return `${Math.floor(hours)}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–';

export const fmtDay = (day: string) => day.slice(5);

/** Per-step deep link on GitHub, same anchor GitHub uses (#step:N:1). */
export const stepUrl = (jobUrl: string, step: number) => `${jobUrl}#step:${step}:1`;

export const prList = (prs: string | number[] | null | undefined): number[] =>
  !prs ? [] : Array.isArray(prs) ? prs : String(prs).split(',').map(Number);
