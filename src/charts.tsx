import { Bar, CartesianGrid, ComposedChart, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { TrendPoint } from './api';
import { fmtDay } from './format';

const axis = { stroke: '#8b949e', fontSize: 11 };
const grid = <CartesianGrid stroke="#2b3340" strokeDasharray="3 3" />;
const tip = { contentStyle: { background: '#151b23', border: '1px solid #2b3340', borderRadius: 6 }, labelStyle: { color: '#e6edf3' } };
const min = (s: number | null) => (s === null || s === undefined ? null : Math.round((s / 60) * 10) / 10);

/** Median / mean / p90 run duration per day: the "is CI getting faster" chart. */
export function DurationTrend({ data }: { data: TrendPoint[] }) {
  const rows = data.map((p) => ({ day: fmtDay(p.day), median: min(p.median_s), mean: min(p.mean_s), p90: min(p.p90_s), runs: p.runs }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={rows} margin={{ left: -10, right: 8, top: 8 }}>
        {grid}<XAxis dataKey="day" {...axis} /><YAxis {...axis} unit="m" />
        <Tooltip {...tip} formatter={(v) => `${v} min`} /><Legend />
        <Line isAnimationActive={false} type="monotone" dataKey="median" stroke="#58a6ff" dot={false} strokeWidth={2} name="median" />
        <Line isAnimationActive={false} type="monotone" dataKey="mean" stroke="#3fb950" dot={false} name="mean" />
        <Line isAnimationActive={false} type="monotone" dataKey="p90" stroke="#d29922" dot={false} strokeDasharray="4 3" name="p90" />
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Compute hours per day (bars) vs average job queue wait (line). */
export function ComputeTrend({ data }: { data: TrendPoint[] }) {
  const rows = data.map((p) => ({ day: fmtDay(p.day), compute: Math.round((p.compute_s / 3600) * 10) / 10, queue: min(p.avg_queue_s), runs: p.runs }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={rows} margin={{ left: -10, right: 8, top: 8 }}>
        {grid}<XAxis dataKey="day" {...axis} />
        <YAxis yAxisId="l" {...axis} unit="h" /><YAxis yAxisId="r" orientation="right" {...axis} unit="m" />
        <Tooltip {...tip} /><Legend />
        <Bar isAnimationActive={false} yAxisId="l" dataKey="compute" fill="#2f81f7" name="compute (h)" />
        <Line isAnimationActive={false} yAxisId="r" type="monotone" dataKey="queue" stroke="#d29922" dot={false} name="avg queue wait (min)" />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function FailureTrend({ data }: { data: TrendPoint[] }) {
  const rows = data.map((p) => ({ day: fmtDay(p.day), failure: p.failure_rate === null ? null : Math.round(p.failure_rate * 100), runs: p.runs }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={rows} margin={{ left: -10, right: 8, top: 8 }}>
        {grid}<XAxis dataKey="day" {...axis} />
        <YAxis yAxisId="l" {...axis} unit="%" domain={[0, 100]} /><YAxis yAxisId="r" orientation="right" {...axis} />
        <Tooltip {...tip} /><Legend />
        <Bar isAnimationActive={false} yAxisId="r" dataKey="runs" fill="#2b3340" name="runs" />
        <Line isAnimationActive={false} yAxisId="l" type="monotone" dataKey="failure" stroke="#f85149" dot={false} strokeWidth={2} name="failure rate (%)" />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function SeriesChart({ data, unit = '', keyName, color = '#58a6ff', label }: { data: { ts: string; value: number | null }[]; unit?: string; keyName?: string; color?: string; label: string }) {
  const rows = data.map((p) => ({ t: new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), value: p.value }));
  return (
    <ResponsiveContainer width="100%" height={150}>
      <LineChart data={rows} margin={{ left: -10, right: 8, top: 8 }}>
        {grid}<XAxis dataKey="t" {...axis} minTickGap={40} /><YAxis {...axis} unit={unit} />
        <Tooltip {...tip} /><Line type="monotone" dataKey="value" name={keyName ?? label} stroke={color} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
