import type {
  DataOrigin,
  DomainScoreModel,
  HealthScoreCoverage,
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
import { meanOfNullable, normalizeToScore, ratio, round, sum } from "./math";

/**
 * 健康度打分（确定性）。
 *
 * 规则（口径见 DERIVED_DEFINITIONS.healthScore）：
 * 1. 指标归一化：把指标值按阈值映射到 0-100 分；
 * 2. 维度得分 = 该域内有数据指标得分的算术平均（无数据指标不计入分母）；
 * 3. 综合得分 = Σ(维度得分 × 维度权重)，仅对"有数据"的维度重新归一化权重，
 *    并附 coverage 说明这个分数覆盖了多大范围（数据源分批接入期间必须显式告知）；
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

/** 覆盖权重低于该阈值时判为低置信，UI 与报告必须显式提示 */
export const LOW_CONFIDENCE_COVERED_WEIGHT = 0.5;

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

  const coverage = buildCoverage(dimensions, scored);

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
    coverage,
    window,
    origin,
  };
}

/**
 * 维度覆盖情况：总分只反映已接入数据的那部分维度。
 *
 * 为什么必须与总分同时给出：数据源是分批接入的。只有单一维度有数时，
 * 一个"仅按该维度归一化"的分数很容易被读成全面体检结论；
 * 反过来，若因为其余维度缺数就把总分压成 0，又会让用户误判供应商极差。
 * 所以这里既不改分数，也不藏缺口，而是把覆盖范围显式量化 + 一句话说明。
 */
export function buildCoverage(
  dimensions: DomainScoreModel[],
  scored: DomainScoreModel[],
): HealthScoreCoverage {
  const allWeight = sum(dimensions.map((d) => d.weight));
  const coveredWeight = ratio(sum(scored.map((d) => d.weight)), allWeight);

  const missing = dimensions
    .filter((d) => d.status === "no_data")
    .map((d) => d.label);

  const percent =
    coveredWeight === null ? 0 : round(coveredWeight * 100, 1);

  const note =
    scored.length === 0
      ? `综合得分无可计分维度（${ALL_DOMAINS.length} 个维度均无数据），当前分数不具备结论意义`
      : missing.length === 0
        ? `综合得分覆盖全部 ${dimensions.length} 个维度（权重占比 100%）`
        : `综合得分仅基于已接入数据的 ${scored.length}/${dimensions.length} 个维度加权归一（权重占比 ${percent}%），未覆盖维度：${missing.join("、")}；这些维度不计入扣分，得分不代表全维度体检结论`;

  return {
    scoredDomains: scored.length,
    totalDomains: dimensions.length,
    coveredWeight: round(coveredWeight ?? 0, 4),
    confidence:
      (coveredWeight ?? 0) < LOW_CONFIDENCE_COVERED_WEIGHT ? "low" : "normal",
    note,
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
