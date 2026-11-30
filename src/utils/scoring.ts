import type {
  DataOrigin,
  DomainScoreModel,
  HealthLevel,
  HealthScoreModel,
  MetricDomain,
  MetricId,
  MetricValue,
  NullableNumber,
  TimeWindow,
} from "@/types";
import {
  DOMAIN_LABELS,
  DOMAIN_WEIGHTS,
  getDerivedDefinition,
  getMetricIdsByDomain,
  isScoredMetric,
} from "@/adapters";
import { meanOfNullable, normalizeToScore, round, sum } from "./math";

/**
 * 健康度打分（确定性）。
 *
 * 规则（口径见 DERIVED_DEFINITIONS.healthScore）：
 * 1. 指标归一化：把指标值按阈值映射到 0-100 分；
 * 2. 维度得分 = 该域内有数据指标得分的算术平均（无数据指标不计入分母）；
 * 3. 综合得分 = Σ(维度得分 × 维度权重)，仅对"有数据"的维度重新归一化权重；
 * 4. 不使用任何 AI/启发式：同样的输入永远得到同样的分数与等级。
 */

/** 综合得分 → 等级 的边界 */
export const SCORE_LEVEL_BOUNDS = {
  healthy: 90,
  watch: 75,
  risk: 60,
} as const;

/** 报告结论边界（比等级更保守，对外复盘用） */
export const VERDICT_BOUNDS = {
  pass: 90,
  conditionalPass: 75,
  needsImprovement: 60,
} as const;

/** 全部域，顺序固定（报告与雷达图按此顺序渲染） */
export const ALL_DOMAINS: MetricDomain[] = [
  "quality",
  "conversion",
  "performance",
  "service",
  "risk",
];

/** 综合得分 → 健康度等级 */
export function scoreToLevel(score: NullableNumber): HealthLevel {
  if (score === null) return "no_data";
  if (score >= SCORE_LEVEL_BOUNDS.healthy) return "healthy";
  if (score >= SCORE_LEVEL_BOUNDS.watch) return "watch";
  if (score >= SCORE_LEVEL_BOUNDS.risk) return "risk";
  return "critical";
}

/**
 * 单个指标归一化到 0-100。
 * 优先用阈值分档边界作为 floor/ceiling；无阈值时按 status 给保守分。
 *
 * 口径中显式 `scored: false` 的诊断型指标（量级、归属结构性口径）
 * 不参与打分：照常展示与写入报告，但不进入维度得分与 topIssues。
 */
export function scoreMetric(metric: MetricValue): NullableNumber {
  if (metric.definition.scored === false) return null;
  if (metric.value === null || metric.status === "no_data") return null;

  const { definition } = metric;
  const thresholds = definition.thresholds;

  if (!thresholds) {
    // 无阈值的指标：按等级给固定分，避免凭空造数字
    return STATUS_FALLBACK_SCORE[metric.status];
  }

  const { direction } = definition;
  // floor = risk 边界（越过即 critical），ceiling = healthy 边界
  const scored = normalizeToScore(
    metric.value,
    thresholds.risk,
    thresholds.healthy,
    direction,
  );
  if (scored === null) return null;

  // 已越过 risk 边界（critical）时，分数压到 40 以下以体现严重度
  if (metric.status === "critical") {
    return round(Math.min(scored, 40), 2);
  }
  return scored;
}

/** 无阈值指标按等级给分 */
const STATUS_FALLBACK_SCORE: Record<HealthLevel, number> = {
  healthy: 100,
  watch: 80,
  risk: 60,
  critical: 30,
  no_data: 0,
};

/** 计算单个维度得分 */
export function computeDomainScore(
  domain: MetricDomain,
  metrics: Record<MetricId, MetricValue>,
): DomainScoreModel {
  // 只保留"已计算 + 计分"的指标，避免诊断型口径稀释维度得分
  const metricIds = getMetricIdsByDomain(domain).filter(
    (id) => id in metrics && isScoredMetric(id),
  );
  const scores = metricIds
    .map((id) => scoreMetric(metrics[id]))
    .filter((s): s is number => s !== null);

  // 无数据维度：score 记 0 但 status 为 no_data，综合得分会将其剔除
  const avg = meanOfNullable(scores);
  const hasData = avg !== null;
  const score = hasData ? round(avg, 2) : 0;
  const weight = DOMAIN_WEIGHTS[domain];

  return {
    domain,
    label: DOMAIN_LABELS[domain],
    score,
    weight,
    weightedContribution: round(score * weight, 2),
    metricIds,
    status: hasData ? scoreToLevel(score) : "no_data",
    definition: getDerivedDefinition("healthScore"),
  };
}

/** 计算综合健康度 */
export function computeHealthScore(
  metrics: Record<MetricId, MetricValue>,
  window: TimeWindow,
  origin: DataOrigin,
): HealthScoreModel {
  const dimensions = ALL_DOMAINS.map((domain) =>
    computeDomainScore(domain, metrics),
  );

  // 仅对有数据的维度重新归一化权重，避免缺数拉低总分
  const scored = dimensions.filter((d) => d.status !== "no_data");
  const weightTotal = sum(scored.map((d) => d.weight));

  const totalScore =
    weightTotal === 0
      ? 0
      : round(sum(scored.map((d) => (d.score * d.weight) / weightTotal)), 1);

  const level = scored.length === 0 ? "no_data" : scoreToLevel(totalScore);

  // 主要扣分项：按 (100 - 指标得分) × 域权重 排序
  const topIssues = dimensions
    .flatMap((dimension) =>
      dimension.metricIds
        .map((metricId) => {
          const metric = metrics[metricId];
          const score = scoreMetric(metric);
          if (score === null) return null;
          const gap = 100 - score;
          if (gap <= 0) return null;
          return {
            metricId,
            label: metric.definition.name,
            impact: round(gap * dimension.weight, 2),
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    )
    .sort((a, b) => b.impact - a.impact)
    .slice(0, 5);

  return {
    totalScore,
    level,
    dimensions,
    definition: getDerivedDefinition("healthScore"),
    topIssues,
    window,
    origin,
  };
}

/** 雷达图数据（报告与看板共用） */
export function toRadarData(
  healthScore: HealthScoreModel,
): { label: string; score: number; max: number }[] {
  return healthScore.dimensions.map((dimension) => ({
    label: dimension.label,
    score: dimension.status === "no_data" ? 0 : dimension.score,
    max: 100,
  }));
}
