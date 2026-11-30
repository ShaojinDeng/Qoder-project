import type {
  HealthLevel,
  ImprovementAction,
  MetricId,
  MetricValue,
  RiskItem,
  SupplierMetricSnapshot,
} from "@/types";
import { formatMetricValue } from "@/utils/format";
import { addDays } from "@/utils/time";

/**
 * 风险条目与改进行动生成（确定性规则）。
 *
 * 规范（SPEC.md）：
 * - 不允许模型生成措辞：文案由"指标名 + 阈值 + 计算值"模板拼装；
 * - 目标值一律取该指标口径中的 healthy 阈值，不另设目标；
 * - 优先级、期限均由 status 与 impact 按固定规则推导。
 */

/** status → 行动优先级 */
const PRIORITY_BY_STATUS: Record<HealthLevel, ImprovementAction["priority"]> = {
  critical: "P0",
  risk: "P1",
  watch: "P2",
  healthy: "P2",
  no_data: "P2",
};

/** status → 风险等级 */
const RISK_LEVEL_BY_STATUS: Record<HealthLevel, RiskItem["level"]> = {
  critical: "critical",
  risk: "high",
  watch: "medium",
  healthy: "low",
  no_data: "low",
};

/** status → 建议完成期限（距报告窗口结束日的天数） */
const DUE_DAYS_BY_STATUS: Record<HealthLevel, number> = {
  critical: 14,
  risk: 30,
  watch: 60,
  healthy: 90,
  no_data: 90,
};

/** 参与风险/行动生成的指标顺序 */
const ACTION_METRIC_ORDER: MetricId[] = [
  // quality
  "search_accuracy_rate",
  "inaccuracy_event_count",
  // conversion
  "valid_availability_rate",
  "price_verify_match_rate",
  "order_request_rate",
  "order_success_rate",
  "end_to_end_conversion_rate",
  // performance
  "p95_response_ms",
  // service / risk
  "supplier_side_fail_share",
  "pending_investigation_share",
];

/** 生成风险条目 */
export function buildRiskItems(snapshot: SupplierMetricSnapshot): RiskItem[] {
  const items: RiskItem[] = [];

  for (const id of ACTION_METRIC_ORDER) {
    const metric = snapshot.metrics[id];
    if (!metric) continue;
    if (metric.status === "healthy" || metric.status === "no_data") continue;

    const { definition } = metric;
    const threshold = definition.thresholds?.healthy;

    const targetText =
      threshold === undefined
        ? "需结合业务目标进一步确认"
        : definition.direction === "higher_is_better"
          ? `内部管理目标为 ≥ ${formatMetricValue(threshold, definition.kind)}`
          : `内部管理目标为 ≤ ${formatMetricValue(threshold, definition.kind)}`;

    items.push({
      title: `${definition.name}${STATUS_SUFFIX[metric.status]}`,
      description:
        `${definition.name}本期为 ${metric.displayValue}，${targetText}。` +
        `口径：${definition.formula}；统计范围：${definition.scope}。`,
      level: RISK_LEVEL_BY_STATUS[metric.status],
      metricIds: [id],
      evidence: [
        `当前值 ${metric.displayValue}`,
        metric.sampleSize === null
          ? "样本量未知"
          : `样本量 ${metric.sampleSize}`,
        ...(metric.comparison && metric.comparison.delta !== null
          ? [`环比变化 ${metric.comparison.delta}`]
          : []),
      ],
    });
  }

  const levelRank: Record<RiskItem["level"], number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };

  return items.sort((a, b) => levelRank[b.level] - levelRank[a.level]);
}

const STATUS_SUFFIX: Record<HealthLevel, string> = {
  healthy: "表现良好",
  watch: "需关注",
  risk: "存在风险",
  critical: "严重不达标",
  no_data: "数据缺失",
};

/** 生成改进行动建议 */
export function buildImprovementActions(
  snapshot: SupplierMetricSnapshot,
): ImprovementAction[] {
  const actions: ImprovementAction[] = [];
  const windowEnd = snapshot.window.end;

  // 以健康度扣分项为主轴，保证行动与总分逻辑一致
  const rankedIssues = [...snapshot.healthScore.topIssues];

  const seen = new Set<MetricId>();

  for (const issue of rankedIssues) {
    const metric = snapshot.metrics[issue.metricId];
    if (!metric || metric.status === "healthy") continue;
    if (seen.has(issue.metricId)) continue;
    seen.add(issue.metricId);

    const action = buildAction(metric, windowEnd, actions.length + 1);
    actions.push(action);
  }

  // 补充：未进入 topIssues 但状态为 critical/risk 的指标
  for (const id of ACTION_METRIC_ORDER) {
    if (seen.has(id)) continue;
    const metric = snapshot.metrics[id];
    if (!metric) continue;
    if (metric.status !== "critical" && metric.status !== "risk") continue;

    seen.add(id);
    actions.push(buildAction(metric, windowEnd, actions.length + 1));
  }

  const priorityRank: Record<ImprovementAction["priority"], number> = {
    P0: 3,
    P1: 2,
    P2: 1,
  };

  return actions.sort(
    (a, b) => priorityRank[b.priority] - priorityRank[a.priority],
  );
}

/** 单条行动：模板 + 口径阈值 + 规则化期限 */
function buildAction(
  metric: MetricValue,
  windowEnd: string,
  index: number,
): ImprovementAction {
  const { definition } = metric;
  const threshold = definition.thresholds?.healthy;
  const priority = PRIORITY_BY_STATUS[metric.status];

  const target =
    threshold === undefined
      ? undefined
      : definition.direction === "higher_is_better"
        ? `${definition.name}回升至 ≥ ${formatMetricValue(threshold, definition.kind)}`
        : `${definition.name}降低至 ≤ ${formatMetricValue(threshold, definition.kind)}`;

  const actionText = ACTION_TEMPLATE[definition.domain](
    definition.name,
    metric.displayValue,
    target,
  );

  return {
    id: `ACT-${String(index).padStart(3, "0")}`,
    action: actionText,
    metricIds: [metric.id],
    priority,
    owner: OWNER_BY_DOMAIN[definition.domain],
    party: PARTY_BY_DOMAIN[definition.domain],
    dueBy: addDays(windowEnd, DUE_DAYS_BY_STATUS[metric.status]),
    ...(target ? { target } : {}),
  };
}

/** 按域的负责人建议（内部协作口径，可在导出前覆盖） */
const OWNER_BY_DOMAIN: Record<MetricValue["definition"]["domain"], string> = {
  quality: "分销质量对接人",
  conversion: "分销运营负责人",
  performance: "供应商技术对接人",
  service: "供应商管理专员",
  risk: "分销技术负责人",
};

/**
 * 按域的协同方。
 *
 * 报告是给双方复盘用的：必须写清某条行动是供应商侧改、我方侧改，
 * 还是需要双方联合排查，否则行动项落地时无人认领。
 */
const PARTY_BY_DOMAIN: Record<
  MetricValue["definition"]["domain"],
  NonNullable<ImprovementAction["party"]>
> = {
  quality: "supplier",
  conversion: "both",
  performance: "supplier",
  service: "both",
  risk: "platform",
};

/** 按域的行动文案模板 */
const ACTION_TEMPLATE: Record<
  MetricValue["definition"]["domain"],
  (name: string, current: string, target?: string) => string
> = {
  quality: (name, current, target) =>
    `针对「${name}」（当前 ${current}）拉取报价不准明细开展根因分析，要求供应商核对价格与库存同步链路并回执整改结论${target ? `，目标：${target}` : ""}。`,
  conversion: (name, current, target) =>
    `针对「${name}」（当前 ${current}）按漏斗环节拆解流失会话，与供应商共同确认拦截原因归属并制定提升方案${target ? `，目标：${target}` : ""}。`,
  performance: (name, current, target) =>
    `针对「${name}」（当前 ${current}）复盘慢响应时段与接口分布，要求供应商核查其上游依赖与限流策略${target ? `，目标：${target}` : ""}。`,
  service: (name, current, target) =>
    `针对「${name}」（当前 ${current}）复核失败事件归因结论，明确供应商侧与我方侧的分工与整改责任${target ? `，目标：${target}` : ""}。`,
  risk: (name, current, target) =>
    `针对「${name}」（当前 ${current}）由我方发起联合排查，限期完成归因定位并回填结论${target ? `，目标：${target}` : ""}。`,
};
