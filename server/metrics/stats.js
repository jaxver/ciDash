export const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

export function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.round(fraction * (ordered.length - 1))))];
}

export const median = (values) => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = ordered.length / 2;
  return ordered.length % 2 ? ordered[Math.floor(mid)] : (ordered[mid - 1] + ordered[mid]) / 2;
};

/** Summary of a list of durations in seconds. */
export function summarize(values) {
  return {
    count: values.length,
    median_s: median(values),
    mean_s: mean(values),
    p90_s: percentile(values, 0.9),
    total_s: values.reduce((a, b) => a + b, 0),
  };
}

export function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}
