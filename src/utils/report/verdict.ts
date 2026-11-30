import type {
  HealthScoreModel,
  MetricComparison,
  MetricId,
  MetricValue,
  ReportVerdict,
  SummaryPoint,
} from "@/types";
import { VERDICT_LABELS, formatDelta, formatDeltaRate } from "@/utils/format";
import { VERDICT_BOUNDS } from "@/utils/scoring";

/**
 * 结论与摘要文案生成（确定性）。
 *
 * 规范（SPEC.md）：
 * - 文案一律由"模板 + 计算值"拼装，模板里的每个数字都来自 MetricValue，
 *   禁止在此处硬编码任何业务数值；
 * - 同样的快照永远生成同样的结论文字，保证报告可复现。
 */

/** 综合得分 → 报告结论 */
export function resolveVerdict(score: number, hasData: boolean): ReportVerdict {
  if (!hasData) return "critical";
  if (score >= VERDICT_BOUNDS.pass) return "pass";
  if (score >= VERDICT_BOUNDS.conditionalPass) return "conditional_pass";
  if (score >= VERDICT_BOUNDS.needsImprovement) return "needs_improvement";
  return "critical";
}

/** 结论中文标签 */
export function verdictLabel(verdict: ReportVerdict): string {
  return VERDICT_LABELS[verdict];
}

/** 取指标的支撑证据文案，如 `96.2%（环比 +1.4pp / +1.5%）` */
export function metricEvidence(metric: MetricValue): string {
  const base = `${metric.definition.name} ${metric.displayValue}`;
  const comparison = metric.comparison;

  if (!comparison || comparison.delta === null) return base;

  const trendText = TREND_TEXT[comparison.trend];
  return `${base}（环比 ${formatDelta(metric)} / ${formatDeltaRate(comparison.deltaRate)}${trendText}）`;
}

type MetricTrend = NonNullable<MetricComparison>["trend"];

const TREND_TEXT: Record<MetricTrend, string> = {
  improved: "，改善",
  worsened: "，恶化",
  flat: "，持平",
  unknown: "",
};

/** 严重度映射 */
function severityOf(metric: MetricValue): SummaryPoint["severity"] {
  switch (metric.status) {
    case "critical":
      return "critical";
    case "risk":
      return "risk";
    case "watch":
      return "watch";
    default:
      return "info";
  }
}

/** 参与摘要的指标顺序：先看板的 KPI，再看归属结构与风险 */
const SUMMARY_METRIC_PRIORITY: MetricId[] = [
  "search_accuracy_rate",
  "order_success_rate",
  "end_to_end_conversion_rate",
  "price_verify_match_rate",
  "valid_availability_rate",
  "p95_response_ms",
  "supplier_side_fail_share",
  "pending_investigation_share",
  "search_request_count",
  "inaccuracy_event_count",
];

/** 生成摘要亮点（表现达标 / 改善的指标） */
export function buildHighlights(
  metrics: Record<MetricId, MetricValue>,
  limit = 4,
): SummaryPoint[] {
  const points: SummaryPoint[] = [];

  for (const id of SUMMARY_METRIC_PRIORITY) {
    const metric = metrics[id];
    if (!metric || metric.status === "no_data") continue;
    if (
      metric.status !== "healthy" &&
      metric.comparison?.trend !== "improved"
    ) {
      continue;
    }

    points.push({
      text: buildPointText(metric),
      metricIds: [id],
      evidence: [metricEvidence(metric)],
      severity: severityOf(metric),
    });

    if (points.length >= limit) break;
  }

  return points;
}

/** 生成摘要风险（关注 / 风险 / 严重 / 恶化的指标） */
export function buildRisks(
  metrics: Record<MetricId, MetricValue>,
  limit = 5,
): SummaryPoint[] {
  const candidates: { point: SummaryPoint; rank: number }[] = [];

  for (const id of SUMMARY_METRIC_PRIORITY) {
    const metric = metrics[id];
    if (!metric || metric.status === "no_data") continue;

    const isBad =
      metric.status === "critical" ||
      metric.status === "risk" ||
      metric.status === "watch" ||
      metric.comparison?.trend === "worsened";

    if (!isBad) continue;

    candidates.push({
      point: {
        text: buildPointText(metric),
        metricIds: [id],
        evidence: [metricEvidence(metric)],
        severity: severityOf(metric),
      },
      rank: SEVERITY_RANK[severityOf(metric)],
    });
  }

  return candidates
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map((c) => c.point);
}

const SEVERITY_RANK: Record<SummaryPoint["severity"], number> = {
  critical: 4,
  risk: 3,
  watch: 2,
  info: 1,
};

/** 单条结论文案：模板 + 口径 + 计算值 */
function buildPointText(metric: MetricValue): string {
  const { definition } = metric;
  const threshold = definition.thresholds?.healthy;

  const targetText =
    threshold === undefined
      ? ""
      : definition.direction === "higher_is_better"
        ? `（内部管理目标 ≥ ${threshold}${definition.unit}）`
        : `（内部管理目标 ≤ ${threshold}${definition.unit}）`;

  const statusText = STATUS_TEXT[metric.status];
  return `${definition.name}当前为 ${metric.displayValue}${targetText}，判定为${statusText}。`;
}

const STATUS_TEXT: Record<MetricValue["status"], string> = {
  healthy: "达标",
  watch: "需关注",
  risk: "存在风险",
  critical: "严重不达标",
  no_data: "无数据",
};

/** 综合结论段落 */
export function buildOverallStatement(
  healthScore: HealthScoreModel,
  supplierName: string,
  windowLabel: string,
): string {
  const verdict = resolveVerdict(
    healthScore.totalScore,
    healthScore.level !== "no_data",
  );

  const weakest = [...healthScore.dimensions]
    .filter((d) => d.status !== "no_data")
    .sort((a, b) => a.score - b.score)[0];

  const weakestText = weakest
    ? `其中「${weakest.label}」维度得分最低（${weakest.score} 分，权重 ${(weakest.weight * 100).toFixed(0)}%），是本期主要短板。`
    : "";

  const dimensionText = healthScore.dimensions
    .filter((d) => d.status !== "no_data")
    .map((d) => `${d.label} ${d.score} 分`)
    .join("、");

  // 数据源分批接入期间，总分只覆盖部分维度：结论里必须写明覆盖范围，
  // 否则外部复盘方会把"局部得分"读成"全维度体检结论"。
  const coverage = healthScore.coverage;
  const coverageText =
    coverage.scoredDomains < coverage.totalDomains ? `${coverage.note}。` : "";

  return (
    `${supplierName}（${windowLabel}）综合健康度得分为 ${healthScore.totalScore} 分，` +
    `体检结论为「${verdictLabel(verdict)}」。` +
    (dimensionText ? `分维度得分：${dimensionText}。` : "") +
    coverageText +
    weakestText +
    `本报告全部数字由系统按既定口径确定性计算，口径明细见附录。`
  );
}

/** 帕累托主因结论 */
export function buildParetoConclusion(
  rows: {
    code: string;
    label: string;
    count: number;
    share: number;
    cumulativeShare: number;
  }[],
  totalCount: number,
  paretoCutCount: number,
  paretoThreshold: number,
): string {
  if (rows.length === 0 || totalCount === 0) {
    return "统计窗口内无质量错误记录。";
  }

  const mainCauses = rows.slice(0, paretoCutCount);
  const labels = mainCauses
    .map(
      (r) => `${r.label}（${r.count} 次，占 ${(r.share * 100).toFixed(1)}%）`,
    )
    .join("、");

  const cumulative = mainCauses[mainCauses.length - 1]?.cumulativeShare ?? 0;

  return (
    `窗口内共记录质量错误 ${totalCount} 次。` +
    `按帕累托分析（累计占比 ${(paretoThreshold * 100).toFixed(0)}% 截断），主要成因为 ${paretoCutCount} 类：${labels}，` +
    `合计占全部错误的 ${(cumulative * 100).toFixed(1)}%。建议优先针对上述分类开展根因分析与纠正措施验证。`
  );
}

/** 数据局限声明（报告必须携带，避免对外误读） */
export function buildLimitations(
  gaps: { metricId: MetricId; reason: string }[],
  metrics: Record<MetricId, MetricValue>,
  containsDemoData: boolean,
): string[] {
  const limitations: string[] = [];

  if (containsDemoData) {
    limitations.push(
      "本报告包含演示数据，相关数字不具备业务效力，不得作为对外结论依据。",
    );
  }

  if (gaps.length > 0) {
    const names = gaps
      .map((g) => metrics[g.metricId]?.definition.name ?? g.metricId)
      .join("、");
    limitations.push(`以下指标本期无有效数据，未纳入评分：${names}。`);
  }

  const caveats = new Set<string>();
  for (const metric of Object.values(metrics)) {
    for (const caveat of metric.definition.caveats ?? []) {
      caveats.add(`${metric.definition.name}：${caveat}`);
    }
  }
  limitations.push(...caveats);

  if (limitations.length === 0) {
    limitations.push("本期各指标数据完整，无特别说明的口径局限。");
  }

  return limitations;
}
