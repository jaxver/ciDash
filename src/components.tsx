import type { ReactNode } from 'react';
import { RANGES, useRange } from './api';

/** GitHub-style status glyph for runs, jobs and steps. */
export function StatusIcon({ status, conclusion, size = 16 }: { status: string; conclusion?: string | null; size?: number }) {
  const state = status === 'completed' ? (conclusion ?? 'unknown') : status;
  const common = { width: size, height: size, viewBox: '0 0 16 16', 'aria-label': state, role: 'img' } as const;
  switch (state) {
    case 'success':
      return <svg {...common} className="ico ok"><path fill="currentColor" d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16Zm3.78-9.72a.75.75 0 0 0-1.06-1.06L6.75 9.19 5.28 7.72a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0Z" /></svg>;
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return <svg {...common} className="ico bad"><path fill="currentColor" d="M2.343 13.657A8 8 0 1 1 13.658 2.343 8 8 0 0 1 2.343 13.657ZM6.03 4.97a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042L6.94 8 4.97 9.97a.749.749 0 0 0 .326 1.275.749.749 0 0 0 .734-.215L8 9.06l1.97 1.97a.749.749 0 0 0 1.275-.326.749.749 0 0 0-.215-.734L9.06 8l1.97-1.97a.749.749 0 0 0-.326-1.275.749.749 0 0 0-.734.215L8 6.94Z" /></svg>;
    case 'cancelled':
      return <svg {...common} className="ico muted"><path fill="currentColor" d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16ZM4.75 7.25h6.5a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5Z" /></svg>;
    case 'skipped':
    case 'neutral':
      return <svg {...common} className="ico muted"><path fill="currentColor" d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16ZM5.5 4.8v6.4l5-3.2Z" /></svg>;
    case 'in_progress':
      return <svg {...common} className="ico warn spin"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="22 12" /></svg>;
    case 'queued':
    case 'waiting':
    case 'pending':
    case 'requested':
      return <svg {...common} className="ico warn"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="8" cy="8" r="2" fill="currentColor" /></svg>;
    default:
      return <svg {...common} className="ico muted"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>;
  }
}

export const statusLabel = (status: string, conclusion?: string | null) =>
  status === 'completed' ? (conclusion ?? 'completed') : status.replace('_', ' ');

export function Card({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || right) && <header className="card-head"><h2>{title}</h2><div>{right}</div></header>}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Kpi({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'bad' | 'ok' | 'warn' }) {
  return (
    <div className={`kpi ${tone ?? ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
    </div>
  );
}

export function RangePicker() {
  const [range, setRange] = useRange();
  return (
    <div className="seg" role="group" aria-label="Time range">
      {RANGES.map((value) => (
        <button key={value} className={value === range ? 'on' : ''} onClick={() => setRange(value)}>{value}</button>
      ))}
    </div>
  );
}

export function Async<T>({ state, children }: { state: { data: T | null; error: string | null; loading: boolean }; children: (data: T) => ReactNode }) {
  if (state.error && !state.data) return <div className="error">Failed to load: {state.error}</div>;
  if (!state.data) return <div className="muted pad">Loading…</div>;
  return <>{children(state.data)}</>;
}

export const ExternalIcon = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.854-1h4.146a.25.25 0 0 1 .25.25v4.146a.25.25 0 0 1-.427.177L13.03 4.03 9.28 7.78a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l3.75-3.75-1.543-1.543A.25.25 0 0 1 10.604 1Z" /></svg>
);
