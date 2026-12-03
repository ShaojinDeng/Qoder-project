import type { DataOrigin, ISODate, NullableNumber } from "./common";
import type { NormalizedRecordKind } from "./mcp";
import type { TimeWindow } from "./query";

/**
 * 指标模型（看板与报告的唯一数值契约）。
 *
 * 三条硬规范（详见 SPEC.md）：
 * 1. 每个指标实例都必须携带 `definition`（metricDefinition 口径说明），
 *    缺失口径的指标不允许进入看板或报告；
 * 2. `value` 一律是已经过 utils 确定性计算的结果，组件不做二次运算；
 * 3. 数据不可用时用 `value: null` + `status: "no_data"`，禁止用 0 兜底。
 */

/** 指标域 */
export type MetricDomain =
  "quality" | "conversion" | "performance" | "service" | "risk";

/**
 * 展示分组（仅页面与报告的分层组织，不参与打分）。
 *
 * 业务约定：技术指标（准确率 / 失败率 / 缓存命中率 / 耗时等）是复盘主体，
 * 展示权重 80%；业务表现（TTV / 订单数 / LOS / Lead Time）是规模背景，
 * 展示权重 20%。综合健康度仍按五维 `MetricDomain` 权重计算，两套口径并存。
 */
export type MetricGroup = "technical" | "business";

/** 指标取值类型，决定格式化与图表编码方式 */
export type MetricValueKind =
  | "ratio"
  | "percent"
  | "count"
  | "duration_days"
  | "duration_hours"
  | "duration_ms"
  | "currency_cny"
  | "score";

/** 指标方向：判断好坏的依据 */
export type MetricDirection = "higher_is_better" | "lower_is_better";

/** 健康度等级 */
export type HealthLevel = "healthy" | "watch" | "risk" | "critical" | "no_data";

/**
 * 指标口径说明（metricDefinition）。
 * 这是"数字可被外部复盘"的前提：报告导出时会原样带出。
 */
export interface MetricDefinition {
  /** 指标中文名，如"来料批次合格率" */
  name: string;
  /** 指标英文/代码名，与 MetricId 对应 */
  code: string;
  /** 所属域 */
  domain: MetricDomain;
  /** 取值类型 */
  kind: MetricValueKind;
  /** 方向 */
  direction: MetricDirection;
  /** 单位文案，如 "%"、"批"、"天"、"元" */
  unit: string;
  /** 计算公式（人类可读），如 "合格批次 / 送检批次 × 100%" */
  formula: string;
  /** 分子口径说明（比率型指标必填） */
  numerator?: string;
  /** 分母口径说明（比率型指标必填） */
  denominator?: string;
  /** 统计范围与时间归属规则，如"按到货日期归属，含委外，不含退货冲销单" */
  scope: string;
  /** 排除项，如"不含免费样品、不含内部调拨" */
  exclusions?: string[];
  /** 源系统 / MCP 工具，如 "mcp:qwen/supplier_quality.query" */
  source: string;
  /** 口径版本号，口径变更时递增 */
  version: string;
  /** 口径负责人（内部） */
  owner?: string;
  /** 已知口径局限，如"质量系统 T+1 同步，当日数据不完整" */
  caveats?: string[];
  /** 阈值分档规则；用于把数值映射到 HealthLevel */
  thresholds?: ThresholdRule;
  /**
   * 是否参与综合健康度打分，缺省为 true。
   *
   * 置为 false 表示"仅诊断用"：该指标照常计算、展示并写入报告，
   * 但不进入维度得分与 topIssues（例如归属方占比这类结构性口径、
   * 以及纯量级指标——量大量小本身不代表供应商好坏）。
   */
  scored?: boolean;
}

/**
 * 阈值分档规则：三个边界把数值切成 healthy / watch / risk / critical 四档。
 *
 * 比较方向由 MetricDefinition.direction 决定：
 * - higher_is_better：value ≥ healthy → healthy，依次向下；低于 risk → critical
 * - lower_is_better：value ≤ healthy → healthy，依次向上；高于 risk → critical
 */
export interface ThresholdRule {
  /** healthy 与 watch 的分界 */
  healthy: number;
  /** watch 与 risk 的分界 */
  watch: number;
  /** risk 与 critical 的分界；越过该值即 critical */
  risk: number;
  /** 样本量下限：低于该值不评级，直接 no_data / 低置信 */
  minSample?: number;
}

/** 环比/同比对比结果 */
export interface MetricComparison {
  /** 上一周期同口径值 */
  previous: NullableNumber;
  /** 绝对差值 = 当前 - 上一周期 */
  delta: NullableNumber;
  /** 相对变化率（小数，0.12 表示 +12%）；上一周期为 0 时为 null */
  deltaRate: NullableNumber;
  /** 变化方向，由 direction 与实际数值共同判定 */
  trend: "improved" | "worsened" | "flat" | "unknown";
  /** 对比窗口，用于报告说明 */
  window: TimeWindow;
}

/** 单个指标的计算结果 */
export interface MetricValue {
  /** 指标 ID */
  id: MetricId;
  /** 口径说明，必填 */
  definition: MetricDefinition;
  /** 计算后的数值；null 表示无数据 */
  value: NullableNumber;
  /** 已格式化的展示文案，由 utils/format 生成，组件直接使用 */
  displayValue: string;
  /** 健康度 */
  status: HealthLevel;
  /** 数据来源与新鲜度 */
  origin: DataOrigin;
  /** 样本量，低样本时 UI 需提示置信度 */
  sampleSize: NullableNumber;
  /** 统计窗口 */
  window: TimeWindow;
  /** 环比结果，未开启对比时为 null */
  comparison: MetricComparison | null;
  /** 该指标本次计算引用的明细条数（可追溯性） */
  evidenceCount?: number;
}

/**
 * 全部指标 ID 的联合类型，新增指标必须在此登记。
 *
 * 业务域：酒店分销供应商（查价 → 验价 → 下单）全链路。
 */
export type MetricId =
  // quality 报价质量
  | "search_accuracy_rate"
  | "search_fail_rate"
  | "inaccuracy_event_count"
  // conversion 全链路转化
  | "search_request_count"
  | "valid_availability_rate"
  | "price_verify_match_rate"
  | "order_request_rate"
  | "order_success_rate"
  | "end_to_end_conversion_rate"
  // conversion 业务表现（订单域，数据源未接线，no_data 占位）
  | "ttv_total_amount"
  | "order_count"
  | "los_avg_nights"
  | "leadtime_avg_days"
  // performance 性能
  | "p95_response_ms"
  | "cache_hit_rate"
  // service 归属与协同
  | "supplier_side_fail_share"
  // risk 待排查风险
  | "pending_investigation_share";

/** 失败/不准原因的归属方：用于双方协同优化，不用于给单方定责 */
export type OwnershipParty = "supplier" | "platform" | "pending";

/** 失败发生的链路阶段 */
export type FailureStage = "search" | "price_verify" | "order";

/** KPI 卡片模型：看板顶部的核心指标位 */
export interface KpiCardModel {
  metric: MetricValue;
  /** 卡片标题（默认取 definition.name，可覆盖） */
  title: string;
  /** 副标题/口径一句话摘要，必须来自 definition，不得另编 */
  caption: string;
  /** 卡片内迷你趋势（sparkline）数据点 */
  sparkline: TrendPoint[];
  /** 展示顺序 */
  order: number;
  /** 展示分组（技术 / 业务），由快照层按 METRIC_GROUPS 盖章，组件不得自行归类 */
  group: MetricGroup;
}

/** 趋势图数据点 */
export interface TrendPoint {
  /** 桶起始日期 */
  date: ISODate;
  /** 桶标签，如 "2026-08" / "2026-W32" */
  label: string;
  /** 该桶的指标值；无数据为 null（图表断点，不插值） */
  value: NullableNumber;
  /** 该桶样本量 */
  sampleSize: NullableNumber;
}

/** 趋势序列 */
export interface TrendSeriesModel {
  metricId: MetricId;
  definition: MetricDefinition;
  granularity: TimeWindow["granularity"];
  points: TrendPoint[];
  /** 参考线（如目标值），来源必须是 definition.thresholds 或查询配置 */
  referenceLines?: { label: string; value: number }[];
  origin: DataOrigin;
}

/** 漏斗阶段 */
export interface FunnelStage {
  /** 阶段编码，如 "po_issued" */
  key: string;
  /** 阶段名称，如 "已下采购订单" */
  label: string;
  /**
   * 绝对数量；`null` 表示**没有已接通数据源覆盖该阶段**。
   *
   * 与 `0` 严格区分：0 是"源提供了明细，窗口内确实没有该阶段记录"，
   * null 是"我们根本没有能力观测该阶段"，后者不得渲染成 0，也不参与卡点判定。
   */
  count: NullableNumber;
  /** 相对首阶段的转化率（小数）；任一端无覆盖时为 null */
  rateFromFirst: NullableNumber;
  /** 相对上一阶段的转化率（小数）；任一端无覆盖时为 null */
  rateFromPrevious: NullableNumber;
  /** 阶段口径说明 */
  definition: MetricDefinition;
}

/**
 * 漏斗模型：酒店分销全链路
 * （查价请求 → 有效有房返回 → 验价请求 → 验价通过 → 下单请求 → 下单成功）。
 * 阶段顺序固定；未被数据源覆盖的阶段必须保留并以 `count: null` 呈现，
 * 不得静默丢弃，也不得用 0 冒充。
 */
export interface FunnelModel {
  stages: FunnelStage[];
  window: TimeWindow;
  origin: DataOrigin;
  /** 阶段间流失明细，用于报告中的"卡点分析" */
  dropoffs?: {
    fromKey: string;
    toKey: string;
    lostCount: number;
    reason?: string;
  }[];
  /**
   * 未被任何已接通源覆盖的阶段数。
   * 大于 0 时 UI 与报告必须显式说明"漏斗不完整"，避免读者把缺口当成流失。
   */
  uncoveredStageCount: number;
}

/** 失败原因 / 报价不准原因分布行 */
export interface ErrorDistributionRow {
  /** 错误分类编码 */
  code: string;
  /** 错误分类名称，如 "报价与验价不一致" */
  label: string;
  /** 发生次数 */
  count: number;
  /** 占比（小数） */
  share: number;
  /** 累计占比（小数），用于帕累托 */
  cumulativeShare: number;
  /** 发生阶段（查价 / 验价 / 下单） */
  stage?: FailureStage;
  /** 归属方：供应商侧 / 我方侧 / 待排查 */
  ownershipParty?: OwnershipParty;
  /** 影响的会话数（同一次用户请求链路计 1） */
  affectedSessions?: number;
  /** 平均处置时长（小时） */
  avgResolutionHours?: NullableNumber;
  /** 环比变化（次数差值） */
  deltaCount?: NullableNumber;
}

/** 错误分布表模型 */
export interface ErrorDistributionModel {
  definition: MetricDefinition;
  rows: ErrorDistributionRow[];
  /** 总错误数 */
  totalCount: number;
  /** 帕累托主因：累计占比首次达到该阈值的分类数量 */
  paretoCutCount: number;
  /** 帕累托阈值（小数），默认 0.8 */
  paretoThreshold: number;
  window: TimeWindow;
  origin: DataOrigin;
}

/** 健康度维度得分 */
export interface DomainScoreModel {
  domain: MetricDomain;
  /** 域中文名 */
  label: string;
  /** 0-100 归一化得分，由 utils/scoring 确定性计算 */
  score: number;
  /** 权重（小数），全部域之和为 1 */
  weight: number;
  /** 加权贡献 = score × weight */
  weightedContribution: number;
  /** 参与打分的指标 */
  metricIds: MetricId[];
  /** 该域健康度 */
  status: HealthLevel;
  definition: MetricDefinition;
}

/**
 * 健康度的维度覆盖情况。
 *
 * 为什么必须有：数据源是分批接入的，早期只有部分维度存在真实数据。
 * 综合得分只对**已接入维度**重新归一化权重（见 utils/scoring），
 * 所以必须同时告诉读者这个分数覆盖了多大范围，
 * 否则一个只覆盖三成权重的得分会被误读成全面体检结论。
 */
export interface HealthScoreCoverage {
  /** 计入总分的维度数 */
  scoredDomains: number;
  /** 全部维度数 */
  totalDomains: number;
  /** 计入总分的权重占比（小数，0-1），已对权重重新归一 */
  coveredWeight: number;
  /** 置信度：coveredWeight < 0.5 时为 low，UI 与报告须显式提示 */
  confidence: "low" | "normal";
  /** 一句话说明，看板与报告直接渲染，不得另编文案 */
  note: string;
}

/** 总体健康度模型 */
export interface HealthScoreModel {
  /** 综合得分 0-100 */
  totalScore: number;
  /** 综合等级 */
  level: HealthLevel;
  /** 各维度得分 */
  dimensions: DomainScoreModel[];
  /** 打分口径说明 */
  definition: MetricDefinition;
  /** 主要扣分项（按贡献排序），用于报告结论 */
  topIssues: { metricId: MetricId; label: string; impact: number }[];
  /**
   * 维度覆盖情况。
   * 部分维度未接入数据时，总分是"已接入维度的有效加权得分"，
   * 必须与 coverage 一并呈现，不得让读者以为是全维度体检结果。
   */
  coverage: HealthScoreCoverage;
  window: TimeWindow;
  origin: DataOrigin;
}

/** 供应商主档信息 */
export interface SupplierProfile {
  code: string;
  name: string;
  /** 供应品类，如 "国内高星酒店直连" */
  category?: string;
  /** 合作等级 */
  tier?: string;
  /** 合作起始日期 */
  since?: ISODate;
  /** 对接负责人 */
  buyer?: string;
  /** 演示画像标签，仅演示数据使用，真实数据不下发 */
  persona?: string;
  origin: DataOrigin;
}

/**
 * 一次查询聚合出的完整看板数据快照。
 * 所有下游组件（KPI/漏斗/趋势/错误表/报告）都只消费该结构。
 */
export interface SupplierMetricSnapshot {
  supplier: SupplierProfile;
  window: TimeWindow;
  /** 全部指标，按 id 索引 */
  metrics: Record<MetricId, MetricValue>;
  kpiCards: KpiCardModel[];
  funnel: FunnelModel;
  trends: TrendSeriesModel[];
  errorDistribution: ErrorDistributionModel;
  healthScore: HealthScoreModel;
  /** 快照生成时间 */
  generatedAt: string;
  /** 整体数据来源（各子项另有自己的 origin） */
  origin: DataOrigin;
  /**
   * 本次查询中已接通数据源声明可产出的记录类型并集。
   * 用于把"源没接通导致的不可观测"与"真的没有记录"区分开，
   * 报告的「数据缺口」章节据此给出准确的缺失原因。
   */
  coveredKinds: NormalizedRecordKind[];
}
