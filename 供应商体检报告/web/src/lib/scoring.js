// 健康分：单指标归一化 → 维度加权 → 综合分 → 等级 + 红线封顶 + 缓存陈旧联动惩罚 + 样本置信度

import { METRICS, DIMENSIONS, REDLINES } from '../data/metricDefinitions.js';

const clamp01 = (x) => Math.max(0, Math.min(1, x));
export const GRADES = [
  { g: 'S', min: 92, label: '优秀', tone: 'good' },
  { g: 'A', min: 85, label: '良好', tone: 'good' },
  { g: 'B', min: 72, label: '合格', tone: 'warn' },
  { g: 'C', min: 58, label: '关注', tone: 'bad' },
  { g: 'D', min: 0, label: '整改', tone: 'danger' },
];

export const toneOfScore = (s) => (s >= 85 ? 'good' : s >= 70 ? 'warn' : s >= 55 ? 'bad' : 'danger');
export const gradeOf = (score) => GRADES.find((x) => score >= x.min);

// 分段线性映射：达标=90~100，警戒=60~90，不达标=25~60，严重劣化=0~25
export function scoreMetric(m, value) {
  if (!m || m.scored === false || value == null || Number.isNaN(value)) return null;
  const { target, warn, fail, direction } = m;
  const best = m.unit === '%' ? (direction === 'up' ? 0.999 : 0) : direction === 'up' ? target * 1.3 : 0;
  const worst = m.unit === '%' ? (direction === 'up' ? 0 : 1) : direction === 'up' ? 0 : (m.fail * 2.2 || target * 3);
  if (direction === 'up') {
    if (value >= target) return 90 + 10 * clamp01((value - target) / Math.max(1e-9, best - target));
    if (value >= warn) return 60 + 30 * clamp01((value - warn) / Math.max(1e-9, target - warn));
    if (value >= fail) return 25 + 35 * clamp01((value - fail) / Math.max(1e-9, warn - fail));
    return 25 * clamp01((value - worst) / Math.max(1e-9, fail - worst));
  }
  if (value <= target) return 90 + 10 * clamp01((target - value) / Math.max(1e-9, target - best));
  if (value <= warn) return 60 + 30 * clamp01((warn - value) / Math.max(1e-9, warn - target));
  if (value <= fail) return 25 + 35 * clamp01((fail - value) / Math.max(1e-9, fail - warn));
  return 25 * clamp01((worst - value) / Math.max(1e-9, worst - fail));
}

export function statusOf(m, value) {
  const s = scoreMetric(m, value);
  if (s == null) return 'info';
  return s >= 85 ? 'good' : s >= 60 ? 'warn' : s >= 35 ? 'bad' : 'danger';
}

export function buildScoreModel(agg, weights = null) {
  const dimWeights = weights || Object.fromEntries(DIMENSIONS.map((d) => [d.id, d.weight]));
  const perMetric = {};
  const perDim = {};
  for (const d of DIMENSIONS) {
    const list = METRICS.filter((m) => m.dim === d.id && m.scored !== false);
    let acc = 0, wsum = 0;
    for (const m of list) {
      const value = agg[m.key];
      const s = scoreMetric(m, value);
      perMetric[m.key] = { value, score: s, status: s == null ? 'info' : statusOf(m, value) };
      if (s != null) { acc += s * m.weight; wsum += m.weight; }
    }
    perDim[d.id] = wsum > 0 ? acc / wsum : null;
  }
  let total = 0, wsum = 0;
  for (const d of DIMENSIONS) {
    if (perDim[d.id] == null) continue;
    total += perDim[d.id] * (dimWeights[d.id] ?? d.weight);
    wsum += dimWeights[d.id] ?? d.weight;
  }
  let composite = wsum > 0 ? total / wsum : 0;

  const redlines = REDLINES.filter((r) => {
    const v = agg[r.metric];
    if (v == null) return false;
    return r.op === 'gt' ? v > r.threshold : v < r.threshold;
  });

  // 缓存陈旧联动惩罚：命中率虚高 + 验价准确率不足
  const stalePenalty = (agg.cacheHitRate > 0.9 && (agg.priceAccuracyRate ?? 1) < 0.9)
    ? Math.min(8, 6 + (agg.cacheHitRate - 0.9) * 40) : 0;
  composite = Math.max(0, composite - stalePenalty);

  let grade = gradeOf(composite);
  let capped = false;
  if (redlines.length && ['S', 'A', 'B'].includes(grade.g)) {
    grade = { g: 'C', min: 58, label: '关注', tone: 'bad' };
    capped = true;
  }
  return {
    composite, perDim, perMetric, dimWeights, redlines, capped, stalePenalty, grade,
    staleFlag: stalePenalty > 0,
  };
}

export function confidence(agg, days) {
  const orders = agg.orderVolume ?? 0;
  if (orders < 30) return { ok: false, level: 'low', note: `窗口内仅 ${orders} 单，样本不足，评分与排名仅供参考` };
  if (orders < 150) return { ok: true, level: 'mid', note: '样本量偏小，建议放宽时间窗口复核' };
  return { ok: true, level: 'high', note: `基于 ${days} 天 / ${orders} 单，样本充足` };
}

export const dimWeightList = (model) => DIMENSIONS.map((d) => ({
  ...d, weight: model.dimWeights[d.id] ?? d.weight, score: model.perDim[d.id],
}));
