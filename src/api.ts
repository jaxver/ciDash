import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface Summary { count: number; median_s: number | null; mean_s: number | null; p90_s: number | null; total_s: number }
export interface Overview {
  runs: number; skipped_runs: number; failure_rate: number | null; duration: Summary; compute_s: number; jobs: number;
  queue: Summary; distinct_prs: number; avg_runs_per_pr: number | null;
}
export interface WorkflowRow extends Summary {
  workflow: string; success: number; failure: number; cancelled: number; skipped: number; failure_rate: number | null;
  compute_s: number; avg_queue_s: number | null;
}
export interface TrendPoint {
  day: string; runs: number; median_s: number; mean_s: number; p90_s: number; failure_rate: number | null;
  compute_s: number; avg_queue_s: number | null;
}
export interface JobStat { job: string; exec: Summary; queue: Summary; failure_rate: number | null }
export interface StepStat extends Summary { job: string; step: string; failure_rate: number | null }
export interface PrRow { pr: number; runs: number; failures: number; compute_s: number; wall_s: number }
export interface PrWorkflowRow { workflow: string; runs: number; distinct_prs: number; avg_runs_per_pr: number; max_runs_per_pr: number }
export interface Retry { workflow: string; head_sha: string; failed_runs: number; wasted_s: number; last_failed_at: string }
export interface Run {
  id: number; workflow_name: string; workflow_path: string | null; run_number: number; run_attempt: number; event: string;
  status: string; conclusion: string | null; head_branch: string; head_sha: string; title: string; actor: string;
  created_at: string; run_started_at: string | null; updated_at: string | null; html_url: string; duration_s: number | null;
  prs?: string | number[] | null;
}
export interface Step { number: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; duration_s: number | null }
export interface Job {
  id: number; run_attempt: number; name: string; status: string; conclusion: string | null; created_at: string | null;
  started_at: string | null; completed_at: string | null; runner_name: string | null; labels: string[]; html_url: string;
  queue_s: number | null; exec_s: number | null; steps: Step[];
}
export interface RunDetail { run: Run & { prs: number[] }; jobs: Job[] }
export interface HostSample {
  ts: string; host: string; target: string; kind: string; state: string; cpu_pct: number | null; mem_bytes: number | null;
  mem_limit: number | null; restarts: number | null; pids: number | null; extra: Record<string, any> | null; stale?: boolean;
}
export interface RunnersPayload {
  github: { name: string; os: string; status: string; busy: boolean; labels: string[]; ts: string }[];
  hosts: HostSample[];
  utilization: { runner: string; jobs: number; busy_s: number; utilization: number | null; median_exec_s: number | null; failure_rate: number | null }[];
  queue_by_label: (Summary & { labels: string })[];
  runner_map: Record<string, { host: string; target: string }>;
}
export interface Health {
  ok: boolean; repo: string; last_sync_at: string | null;
  counts: { runs: number; jobs: number; steps: number; runs_awaiting_jobs: number };
  sync?: { running: boolean; last_error: string | null };
  hosts?: { last_error: string | null };
}
export interface Compare {
  workflow: string; delta_median_s: number | null;
  before: { runs: number; median_s: number; total_s: number; failure_rate: number | null } | null;
  after: { runs: number; median_s: number; total_s: number; failure_rate: number | null } | null;
}

export const RANGES = ['24h', '7d', '14d', '30d', '90d', '180d', 'all'] as const;

export function useRange(): [string, (value: string) => void] {
  const [params, setParams] = useSearchParams();
  const range = params.get('range') || '14d';
  return [range, (value) => setParams((prev) => { const next = new URLSearchParams(prev); next.set('range', value); return next; })];
}

export function useApi<T>(path: string | null, pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const current = useRef(path);
  current.current = path;

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(path);
        if (!response.ok) throw new Error(`${response.status} ${(await response.json().catch(() => ({}))).error ?? response.statusText}`);
        const body = await response.json();
        if (!cancelled && current.current === path) { setData(body); setError(null); }
      } catch (caught) {
        if (!cancelled) setError((caught as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    setLoading(true);
    load();
    const timer = pollMs ? setInterval(load, pollMs) : undefined;
    return () => { cancelled = true; if (timer) clearInterval(timer); };
  }, [path, pollMs]);

  return { data, error, loading };
}

export const qs = (params: Record<string, string | number | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};
