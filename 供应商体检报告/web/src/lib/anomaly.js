// 异常检测：控制图（UCL/LCL）+ Z-score + 连续超阈 + 环比突变
import { METRIC_MAP } from '../data/metricDefinitions.js';

const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

export function movingAvg(series, win = 7) {
  return series.map((p, i) => {
    const from = Math.max(0, i - win + 1);
    return { date: p.date, value: mean(series.slice(from, i + 1).map((x) => x.value)) };
  });
}

export function controlLimits(series) {
  const vals = series.map((p) => p.value);
  const m = mean(vals), sd = std(vals);
  return { center: m, ucl: m + 2.5 * sd, lcl: m - 2.5 * sd, sd };
}

/**
 * 返回异常点列表 [{date, value, z, kind}]
 * kind: 'spike' 单点突变 | 'shift' 连续区间偏移
 */
export function detectAnomalies(series, direction) {
  if (!series || series.length < 8) return [];
  const vals = series.map((p) => p.value);
  const { center, sd } = controlLimits(series);
  if (sd === 0) return [];
  const points = series.map((p, i) => ({ ...p, z: (p.value - center) / sd }));
  const breaches = points.filter((p) => Math.abs(p.z) > 2.5);
  const issues = [];
  let run = [];
  const flush = () => {
    if (run.length >= 3) {
      issues.push({
        kind: 'shift', start: run[0].date, end: run[run.length - 1].date, days: run.length,
        avg: mean(run.map((r) => r.value)), peak: run.reduce((a, b) => (Math.abs(b.z) > Math.abs(a.z) ? b : a)),
      });
    } else if (run.length) {
      run.forEach((r) => issues.push({ kind: 'spike', date: r.date, value: r.value, z: r.z }));
    }
    run = [];
  };
  points.forEach((p, i) => {
    const bad = Math.abs(p.z) > 2.2;
    const prev = i ? points[i - 1] : null;
    const inRun = bad || (prev && Math.abs(prev.z) > 2.2 && Math.abs(p.z) > 1.6);
    if (inRun) run.push(p); else flush();
  });
  flush();
  // 若未形成区间，退化列出最严重的孤立点
  if (!issues.length) {
    const worst = points.filter((p) => Math.abs(p.z) > 2).slice(0, 3);
    worst.forEach((p) => issues.push({ kind: 'spike', date: p.date, value: p.value, z: p.z }));
  }
  void direction; void breaches;
  return issues;
}

// 环比变化：返回 {abs, pct, worse}
export function periodChange(current, previous, metricKey) {
  const m = METRIC_MAP[metricKey];
  if (!m || current == null || previous == null) return { abs: null, pct: null, worse: false };
  const abs = current - previous;
  const pct = previous === 0 ? null : abs / Math.abs(previous);
  const worse = m.direction === 'up' ? abs < 0 : abs > 0;
  return { abs, pct, worse };
}

// 连续 N 天低于/高于警戒线的天数
export function breachStreak(series, metric) {
  if (!metric || !series) return 0;
  const limit = metric.direction === 'up' ? metric.warn : metric.warn;
  let streak = 0, best = 0;
  for (const p of series) {
    const bad = metric.direction === 'up' ? p.value < limit : p.value > limit;
    streak = bad ? streak + 1 : 0;
    best = Math.max(best, streak);
  }
  return best;
}
