import type {
  DataOrigin,
  ErrorDistributionModel,
  ErrorDistributionRow,
  FailureStage,
  FunnelModel,
  FunnelStage,
  HealthLevel,
  MetricComparison,
  MetricDefinition,
  MetricId,
  MetricValue,
  NormalizedRecord,
  NormalizedRecordKind,
  NullableNumber,
  OwnershipParty,
  ThresholdRule,
  TimeWindow,
  TrendPoint,
  TrendSeriesModel,
} from "@/types";
import { getDerivedDefinition, getMetricDefinition } from "@/adapters";
import {
  FLAT_EPSILON,
  delta,
  deltaRate,
  mean,
  meanOfNullable,
  percentile,
  ratio,
  round,
} from "./math";
import { bucketStart, enumerateBuckets, previousWindow } from "./time";
import { formatMetricValue } from "./format";

/**
 * 确定性聚合计算。
 *
 * 规范（SPEC.md）：
 * 1. 纯函数：输入 (records, window, definition) → 输出指标，无随机、无时间依赖；
 * 2. 比率默认由"计数"汇总算出；当源侧已权威给定判定口径时（如供应商准确率的
 *    准确数 / 总请求数），直接采用源侧口径做等价求和，不重新判定、不二次加工；
 * 3. 无数据 → value: null + status: "no_data"，禁止用 0 兜底；
 * 4. 样本量低于 definition.thresholds.minSample 时降级为 no_data，
 *    避免小样本得出极端结论。
 */

/** 各指标的计算规则：从归一化记录里取"分子/分母/求和"的口径 */
type MetricExtractor = (records: NormalizedRecord[]) => {
  value: NullableNumber;
  sampleSize: NullableNumber;
};

/**
 * 命中某维度取值的记录集合（保留权重语义）。
 * 计数一律走 weightByFlag / sumEventWeights，不得直接取 `.length`。
 */
const byFlag = (records: NormalizedRecord[], key: string, yes: string) =>
  records.filter((r) => r.dimensions[key] === yes);

const byKind = (records: NormalizedRecord[], kind: NormalizedRecord["kind"]) =>
  records.filter((r) => r.kind === kind);

/** 命中某维度取值的**事件权重和** */
function weightByFlag(
  records: NormalizedRecord[],
  key: string,
  yes: string,
): number {
  return sumEventWeights(byFlag(records, key, yes));
}

/**
 * 维度存在性：该批记录里是否**至少有一条**携带指定维度。
 *
 * 为什么需要它：`coveredKinds` 只能说明"源声明会产出这类记录"，
 * 说明不了"源在这类记录上提供了这个字段"。
 * 例如 sql_query 准确率模板产出 `search_request`，但只带 accurate 维度，
 * 没有 hasAvailability —— 此时有效有房率是**不可观测**，必须记 null，
 * 绝不能因为"过滤出 0 条"就算成 0%（SPEC.md：null ≠ 0）。
 */
export function hasDimension(
  records: NormalizedRecord[],
  key: string,
): boolean {
  return records.some((r) => r.dimensions[key] !== undefined);
}

/**
 * 带维度存在性门控的比率：分母 = Σweight，分子 = 命中维度的 Σweight。
 *
 * 三种"给不出数"的情形一律 null：
 * 1. 分母权重为 0（窗口内没有该类记录）；
 * 2. 整批记录都没有该维度（源不提供该字段）；
 * 3. ratio 自身分母为 0。
 */
function dimensionRate(
  records: NormalizedRecord[],
  key: string,
  yes: string,
): { value: NullableNumber; sampleSize: NullableNumber } {
  const total = sumEventWeights(records);
  if (total === 0 || !hasDimension(records, key)) {
    return { value: null, sampleSize: null };
  }
  return {
    value: toPercent(ratio(weightByFlag(records, key, yes), total)),
    sampleSize: total,
  };
}

/**
 * 事件权重：一条记录代表的真实事件数，缺省为 1。
 *
 * 只有当源数据量超过可拉取上限、适配层做了分层抽样时才会 ≠ 1
 * （见 ssErrorSessionAdapter：weight = 权威 total / 实际拉取行数）。
 * 全量拉取的源与演示数据权重恒为 1，行为与加权前完全一致。
 *
 * 规范：计数类聚合一律走本函数，不得直接数记录条数，
 * 否则抽样源的量级会被严重低估。
 */
export function eventWeight(record: NormalizedRecord): number {
  const weight = record.weight;
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
    return 1;
  }
  return weight;
}

/** 按权重求和的事件总数 */
export function sumEventWeights(records: NormalizedRecord[]): number {
  return records.reduce((acc, record) => acc + eventWeight(record), 0);
}

/**
 * 加权占比：分子事件权重和 / 全体事件权重和。
 * 分母为 0 时返回 null（沿用 safeDivide 语义，不用 0 兜底）。
 */
function weightedShare(
  matched: NormalizedRecord[],
  all: NormalizedRecord[],
): NullableNumber {
  return ratio(sumEventWeights(matched), sumEventWeights(all));
}

/** 把小数比率转成百分比数值；null 透传（不用 0 兜底） */
const toPercent = (value: NullableNumber): NullableNumber =>
  value === null ? null : value * 100;

/**
 * 记录类型覆盖集：本次查询中**已接通源**声明可产出的 kind 并集。
 *
 * `null` 表示"未声明覆盖信息"（直接调用聚合函数的老用法与单元测试），
 * 此时按全覆盖处理，行为与引入本机制之前完全一致。
 */
export type RecordKindCoverage = ReadonlySet<NormalizedRecordKind> | null;

/** 覆盖集的 kind 固定顺序，保证漏斗与输出顺序稳定 */
export const RECORD_KIND_ORDER: NormalizedRecordKind[] = [
  "search_request",
  "price_verify",
  "order_request",
  "failure_event",
  "cache_stat",
];

/** 把 kind 数组转成覆盖集 */
export function toCoverage(
  kinds: readonly NormalizedRecordKind[],
): RecordKindCoverage {
  return new Set(kinds);
}

/**
 * 指标 → 计算它所依赖的全部记录类型。
 *
 * 语义是「与」：任一依赖类型没有已接通源覆盖，该指标即不可计算，
 * 必须返回 null / no_data，而**不能**因为过滤出 0 条就显示成 0
 * （SPEC.md：`null ≠ 0`）。新增指标必须在此登记，否则编译期报错。
 */
export const METRIC_REQUIRED_KINDS: Record<MetricId, NormalizedRecordKind[]> = {
  search_accuracy_rate: ["search_request"],
  search_fail_rate: ["search_request"],
  inaccuracy_event_count: ["failure_event"],
  search_request_count: ["search_request"],
  valid_availability_rate: ["search_request"],
  price_verify_match_rate: ["price_verify"],
  order_request_rate: ["price_verify", "order_request"],
  order_success_rate: ["order_request"],
  end_to_end_conversion_rate: ["search_request", "order_request"],
  // 业务表现占位：依赖订单明细，无已接通源产出 order_request 时自然 no_data
  ttv_total_amount: ["order_request"],
  order_count: ["order_request"],
  los_avg_nights: ["order_request"],
  leadtime_avg_days: ["order_request"],
  p95_response_ms: ["search_request"],
  cache_hit_rate: ["cache_stat"],
  supplier_side_fail_share: ["failure_event"],
  pending_investigation_share: ["failure_event"],
};

/** 该指标所需的记录类型是否全部被已接通源覆盖 */
export function isMetricCovered(
  id: MetricId,
  coverage: RecordKindCoverage,
): boolean {
  if (coverage === null) return true;
  return METRIC_REQUIRED_KINDS[id].every((kind) => coverage.has(kind));
}

/**
 * 指标未覆盖时给报告「数据缺口」用的原因文案。
 * 列出缺失的记录类型，便于运维判断是"源没接通"还是"源不提供该字段"。
 */
export function uncoveredReason(
  id: MetricId,
  coverage: RecordKindCoverage,
): string {
  if (coverage === null) return "数据缺失";

  const missing = METRIC_REQUIRED_KINDS[id].filter(
    (kind) => !coverage.has(kind),
  );
  if (missing.length === 0) return "数据缺失";

  return `当前已接通的数据源未提供该指标所需的明细（缺 ${missing.join("、")}）`;
}

/** P95 口径使用的分位点，与 metricDefinitions.p95_response_ms.formula 保持一致 */
export const P95_QUANTILE = 0.95;

/**
 * 指标在"记录类型已覆盖"前提下仍算不出数的字段级原因。
 *
 * `METRIC_REQUIRED_KINDS` 只能回答"源有没有这类记录"，回答不了
 * "源在这类记录上有没有给出判定所需的字段"。真实源分批接入时后者更常见：
 * sql_query 准确率模板产出 search_request，却只有 accurate 维度，
 * 没有 hasAvailability / ms ⇒ 有效有房率与 P95 是**不可观测**，
 * 而不是"窗口内没有记录"。两者的运维含义完全不同，必须分开说。
 */
const METRIC_REQUIRED_FIELDS: Partial<
  Record<
    MetricId,
    { kind: NormalizedRecordKind; dimension?: string; field?: string }[]
  >
> = {
  search_accuracy_rate: [{ kind: "search_request", dimension: "accurate" }],
  valid_availability_rate: [
    { kind: "search_request", dimension: "hasAvailability" },
  ],
  price_verify_match_rate: [{ kind: "price_verify", dimension: "matched" }],
  order_request_rate: [{ kind: "price_verify", dimension: "matched" }],
  order_success_rate: [{ kind: "order_request", dimension: "success" }],
  end_to_end_conversion_rate: [{ kind: "order_request", dimension: "success" }],
  p95_response_ms: [{ kind: "search_request", field: "ms" }],
};

/** 字段的中文称谓，用于缺口说明文案 */
const FIELD_LABELS: Record<string, string> = {
  accurate: "准确标记（accurate）",
  hasAvailability: "有房标记（hasAvailability）",
  matched: "验价一致标记（matched）",
  success: "下单结果标记（success）",
  ms: "响应耗时（ms）",
};

/**
 * 返回"已接通源缺少该指标所需字段"的说明；不属于该情形时返回 null。
 *
 * 判据：该 kind **有**记录，但记录上从未出现过所需维度/字段。
 * 若该 kind 一条记录都没有，说明是"窗口内无记录"，交由调用方走原文案。
 */
export function missingFieldReason(
  id: MetricId,
  records: NormalizedRecord[],
): string | null {
  const requirements = METRIC_REQUIRED_FIELDS[id];
  if (!requirements) return null;

  const missing: string[] = [];

  for (const requirement of requirements) {
    const kindRecords = byKind(records, requirement.kind);
    if (kindRecords.length === 0) continue;

    if (requirement.dimension) {
      if (!hasDimension(kindRecords, requirement.dimension)) {
        missing.push(
          FIELD_LABELS[requirement.dimension] ?? requirement.dimension,
        );
      }
    } else if (requirement.field) {
      const present = kindRecords.some(
        (r) =>
          r.fields[requirement.field as keyof typeof r.fields] !== undefined,
      );
      if (!present) {
        missing.push(FIELD_LABELS[requirement.field] ?? requirement.field);
      }
    }
  }

  if (missing.length === 0) return null;
  return `当前已接通的数据源未提供该指标所需的字段（缺 ${missing.join("、")}）`;
}

/** 指标 ID → 取数逻辑。新增指标必须在此登记，否则编译期报错。 */
export const METRIC_EXTRACTORS: Record<MetricId, MetricExtractor> = {
  // ---------- quality 报价质量 ----------
  search_accuracy_rate: (records) => {
    const searches = byKind(records, "search_request");
    // 源侧一行是聚合计数 ⇒ 按权重求和（Σweight = 总请求数），
    // 且源不带 accurate 维度时记 null，不退化成 0%
    return dimensionRate(searches, "accurate", "Y");
  },

  // 与供应商准确率同源同分母的互补展示位：分子换成不准桶（accurate = N）
  search_fail_rate: (records) => {
    const searches = byKind(records, "search_request");
    return dimensionRate(searches, "accurate", "N");
  },

  inaccuracy_event_count: (records) => {
    const events = byKind(records, "failure_event");
    // 按权重求和：抽样源的总量 = Σ weight，全量源等价于记录条数
    const value = sumEventWeights(events);
    return { value: value || null, sampleSize: value || null };
  },

  // ---------- conversion 全链路转化 ----------
  search_request_count: (records) => {
    const searches = byKind(records, "search_request");
    // 量级同样按权重求和：sql_query 源一行 = 一个时间桶的聚合计数
    const value = sumEventWeights(searches);
    return { value: value || null, sampleSize: value || null };
  },

  valid_availability_rate: (records) => {
    const searches = byKind(records, "search_request");
    return dimensionRate(searches, "hasAvailability", "Y");
  },

  price_verify_match_rate: (records) => {
    const verifies = byKind(records, "price_verify");
    return dimensionRate(verifies, "matched", "Y");
  },

  order_request_rate: (records) => {
    const verifies = byKind(records, "price_verify");
    // 验价通过数是本指标的分母：验价源没提供 matched 维度时不可观测
    if (!hasDimension(verifies, "matched")) {
      return { value: null, sampleSize: null };
    }
    const matched = weightByFlag(verifies, "matched", "Y");
    const orders = sumEventWeights(byKind(records, "order_request"));
    return {
      value: toPercent(ratio(orders, matched)),
      sampleSize: matched || null,
    };
  },

  order_success_rate: (records) => {
    const orders = byKind(records, "order_request");
    return dimensionRate(orders, "success", "Y");
  },

  end_to_end_conversion_rate: (records) => {
    const searches = byKind(records, "search_request");
    const orders = byKind(records, "order_request");
    // 分子需要下单成功维度；缺维度时不得按 0 计（会把转化率算成 0%）
    if (!hasDimension(orders, "success")) {
      return { value: null, sampleSize: null };
    }
    const total = sumEventWeights(searches);
    return {
      value: toPercent(ratio(weightByFlag(orders, "success", "Y"), total)),
      sampleSize: total || null,
    };
  },

  // ---------- performance 响应性能 ----------
  p95_response_ms: (records) => {
    // 只统计真正收到响应的查价样本；超时无响应的记录单列于失败分布
    const samples = byKind(records, "search_request")
      .map((r) => r.fields.ms)
      .filter(
        (ms): ms is number => typeof ms === "number" && Number.isFinite(ms),
      );
    return {
      value: percentile(samples, P95_QUANTILE),
      sampleSize: samples.length || null,
    };
  },

  // 缓存命中率：等待缓存监控表（dws_hotel_monitor_search_csh_r_i）接线。
  // 占位提取器恒 null，配合 required kind（cache_stat）未覆盖双保险保证 no_data。
  cache_hit_rate: () => ({ value: null, sampleSize: null }),

  // ---------- 业务表现（等待 qwen 订单 MCP 接线，占位提取器恒 null） ----------
  ttv_total_amount: () => ({ value: null, sampleSize: null }),
  order_count: () => ({ value: null, sampleSize: null }),
  los_avg_nights: () => ({ value: null, sampleSize: null }),
  leadtime_avg_days: () => ({ value: null, sampleSize: null }),

  // ---------- service / risk 归属结构 ----------
  supplier_side_fail_share: (records) =>
    failureShareByParty(records, "supplier"),
  pending_investigation_share: (records) =>
    failureShareByParty(records, "pending"),
};

/** 归属方占比：某归属方事件数 / 全部失败与不准事件数 × 100% */
function failureShareByParty(
  records: NormalizedRecord[],
  party: OwnershipParty,
): { value: NullableNumber; sampleSize: NullableNumber } {
  const events = byKind(records, "failure_event");
  const matched = events.filter((r) => r.dimensions.ownershipParty === party);
  const total = sumEventWeights(events);
  return {
    value: toPercent(weightedShare(matched, events)),
    sampleSize: total || null,
  };
}

/** 依据阈值判定健康度 */
export function evaluateHealthLevel(
  value: NullableNumber,
  definition: MetricDefinition,
  sampleSize: NullableNumber,
): HealthLevel {
  if (value === null || !Number.isFinite(value)) return "no_data";

  const thresholds = definition.thresholds;
  if (!thresholds) return "healthy";

  if (
    thresholds.minSample !== undefined &&
    (sampleSize === null || sampleSize < thresholds.minSample)
  ) {
    return "no_data";
  }

  return applyThresholds(value, thresholds, definition.direction);
}

/** 阈值分档：按方向决定比较方式 */
export function applyThresholds(
  value: number,
  thresholds: ThresholdRule,
  direction: MetricDefinition["direction"],
): HealthLevel {
  const { healthy, watch, risk } = thresholds;

  if (direction === "higher_is_better") {
    if (value >= healthy) return "healthy";
    if (value >= watch) return "watch";
    if (value >= risk) return "risk";
    return "critical";
  }

  // lower_is_better：阈值为"不超过即健康"的上界
  if (value <= healthy) return "healthy";
  if (value <= watch) return "watch";
  if (value <= risk) return "risk";
  return "critical";
}

/** 计算单个指标（含口径、健康度、格式化展示值） */
export function computeMetric(
  id: MetricId,
  records: NormalizedRecord[],
  window: TimeWindow,
  origin: DataOrigin,
  previousRecords?: NormalizedRecord[],
  coverage: RecordKindCoverage = null,
  previousCoverage?: RecordKindCoverage,
): MetricValue {
  const definition = getMetricDefinition(id);

  // 已接通的数据源未覆盖该指标所需明细时，一律记 no_data，
  // 绝不能让"过滤出 0 条"冒充真实的 0（SPEC.md：null ≠ 0）
  const covered = isMetricCovered(id, coverage);
  const extracted = covered ? METRIC_EXTRACTORS[id](records) : null;
  const value = extracted ? extracted.value : null;
  const sampleSize = extracted ? extracted.sampleSize : null;
  const status = evaluateHealthLevel(value, definition, sampleSize);

  const comparison = previousRecords
    ? buildComparison(
        id,
        definition,
        value,
        previousRecords,
        window,
        isMetricCovered(id, previousCoverage ?? coverage),
      )
    : null;

  return {
    id,
    definition,
    value: value === null ? null : round(value, 4),
    displayValue: formatMetricValue(value, definition.kind),
    status,
    origin,
    sampleSize,
    window,
    comparison,
    evidenceCount: covered ? records.length : 0,
  };
}

/** 构造环比对比 */
function buildComparison(
  id: MetricId,
  definition: MetricDefinition,
  current: NullableNumber,
  previousRecords: NormalizedRecord[],
  window: TimeWindow,
  previousCovered: boolean,
): MetricComparison {
  // 对比期按其自身的数据源覆盖门控；未覆盖时不得凭空给出对比值
  const previous = previousCovered
    ? METRIC_EXTRACTORS[id](previousRecords).value
    : null;
  const absDelta = delta(current, previous);
  const rate = deltaRate(current, previous);

  let trend: MetricComparison["trend"] = "unknown";
  if (absDelta !== null && rate !== null) {
    if (Math.abs(rate) < FLAT_EPSILON) {
      trend = "flat";
    } else {
      const improved =
        definition.direction === "higher_is_better"
          ? absDelta > 0
          : absDelta < 0;
      trend = improved ? "improved" : "worsened";
    }
  } else if (absDelta !== null && absDelta === 0) {
    trend = "flat";
  }

  return {
    previous: previous === null ? null : round(previous, 4),
    delta: absDelta === null ? null : round(absDelta, 4),
    deltaRate: rate === null ? null : round(rate, 4),
    trend,
    window: previousWindow(window),
  };
}

/** 批量计算全部指标 */
export function computeAllMetrics(
  ids: MetricId[],
  records: NormalizedRecord[],
  window: TimeWindow,
  origin: DataOrigin,
  previousRecords?: NormalizedRecord[],
  coverage: RecordKindCoverage = null,
  previousCoverage?: RecordKindCoverage,
): Record<MetricId, MetricValue> {
  const result = {} as Record<MetricId, MetricValue>;
  for (const id of ids) {
    result[id] = computeMetric(
      id,
      records,
      window,
      origin,
      previousRecords,
      coverage,
      previousCoverage,
    );
  }
  return result;
}

/** 趋势序列：按粒度分桶，空桶保留为 null（图表断点） */
export function computeTrendSeries(
  id: MetricId,
  records: NormalizedRecord[],
  window: TimeWindow,
  origin: DataOrigin,
  coverage: RecordKindCoverage = null,
): TrendSeriesModel {
  const definition = getMetricDefinition(id);
  const buckets = enumerateBuckets(window);
  const covered = isMetricCovered(id, coverage);

  const byBucket = new Map<string, NormalizedRecord[]>();
  for (const record of records) {
    const key = bucketStart(record.occurredOn, window.granularity);
    const bucket = byBucket.get(key) ?? [];
    bucket.push(record);
    byBucket.set(key, bucket);
  }

  const points: TrendPoint[] = buckets.map((bucket) => {
    const bucketRecords = byBucket.get(bucket.start) ?? [];

    if (!covered || bucketRecords.length === 0) {
      return {
        date: bucket.start,
        label: bucket.label,
        value: null,
        sampleSize: null,
      };
    }

    const { value, sampleSize } = METRIC_EXTRACTORS[id](bucketRecords);
    return {
      date: bucket.start,
      label: bucket.label,
      value: value === null ? null : round(value, 4),
      sampleSize,
    };
  });

  const referenceLines: { label: string; value: number }[] = [];
  if (definition.thresholds) {
    referenceLines.push({
      label: "健康阈值",
      value: definition.thresholds.healthy,
    });
  }

  return {
    metricId: id,
    definition,
    granularity: window.granularity,
    points,
    ...(referenceLines.length > 0 ? { referenceLines } : {}),
    origin,
  };
}

/** 漏斗阶段定义：顺序固定，不可在组件里重排 */
const FUNNEL_STAGES: {
  key: string;
  label: string;
  match: (r: NormalizedRecord) => boolean;
  /**
   * 该阶段可被观测所需的记录类型。
   * 未被已接通源覆盖时 count 记 null（无数据），而不是 0（真无记录）。
   */
  requires: NormalizedRecordKind[];
  /**
   * 该阶段判定所依赖的维度。
   *
   * 与 `requires` 的区别：requires 管"有没有这类记录"，
   * 本字段管"这类记录上有没有这个字段"。源只给聚合计数、
   * 不给该维度时（如 sql_query 源没有 hasAvailability），
   * 阶段同样不可观测，必须记 null，绝不能因为筛出 0 条就画成 0。
   */
  dimension?: string;
}[] = [
  {
    key: "search_request",
    label: "查价请求",
    match: (r) => r.kind === "search_request",
    requires: ["search_request"],
  },
  {
    key: "valid_availability",
    label: "有效有房返回",
    match: (r) =>
      r.kind === "search_request" && r.dimensions.hasAvailability === "Y",
    requires: ["search_request"],
    dimension: "hasAvailability",
  },
  {
    key: "price_verify_request",
    label: "验价请求",
    match: (r) => r.kind === "price_verify",
    requires: ["price_verify"],
  },
  {
    key: "price_verify_matched",
    label: "验价通过",
    match: (r) => r.kind === "price_verify" && r.dimensions.matched === "Y",
    requires: ["price_verify"],
    dimension: "matched",
  },
  {
    key: "order_request",
    label: "下单请求",
    match: (r) => r.kind === "order_request",
    requires: ["order_request"],
  },
  {
    key: "order_success",
    label: "下单成功",
    match: (r) => r.kind === "order_request" && r.dimensions.success === "Y",
    requires: ["order_request"],
    dimension: "success",
  },
];

/** 计算履约漏斗 */
export function computeFunnel(
  records: NormalizedRecord[],
  window: TimeWindow,
  origin: DataOrigin,
  coverage: RecordKindCoverage = null,
): FunnelModel {
  const counts = FUNNEL_STAGES.map((stage) => {
    // 无已接通源覆盖该阶段时记 null（不可观测），不得冒充 0
    if (
      stage.requires.some((kind) => coverage !== null && !coverage.has(kind))
    ) {
      return { ...stage, count: null as NullableNumber };
    }

    // 判定维度在该阶段的记录上整体缺失时同样不可观测
    if (
      stage.dimension &&
      !hasDimension(byKind(records, stage.requires[0]), stage.dimension)
    ) {
      return { ...stage, count: null as NullableNumber };
    }

    const matched = records.filter(stage.match);
    // 按权重求和：聚合计数源一行代表 weight 次真实事件
    return { ...stage, count: sumEventWeights(matched) as NullableNumber };
  });

  const firstCount = counts[0]?.count ?? null;

  const stages: FunnelStage[] = counts.map((stage, index) => {
    const previousCount =
      index === 0 ? stage.count : (counts[index - 1].count ?? null);
    // 首阶段与自身的转化率恒为 1；其余端点缺数据时一律 null，不用 0 兜底
    const rateFromFirst =
      index === 0 && stage.count !== null
        ? 1
        : stage.count === null || firstCount === null
          ? null
          : ratio(stage.count, firstCount);
    const rateFromPrevious =
      stage.count === null || previousCount === null
        ? null
        : ratio(stage.count, previousCount);

    return {
      key: stage.key,
      label: stage.label,
      count: stage.count,
      rateFromFirst: rateFromFirst === null ? null : round(rateFromFirst, 4),
      rateFromPrevious:
        rateFromPrevious === null ? null : round(rateFromPrevious, 4),
      definition: getDerivedDefinition("funnel"),
    };
  });

  const dropoffs = stages
    .map((stage, index) => {
      if (index === 0) return null;
      const previous = stages[index - 1];
      if (stage.count === null || previous.count === null) return null;
      const lost = previous.count - stage.count;
      if (lost <= 0) return null;
      return {
        fromKey: previous.key,
        toKey: stage.key,
        lostCount: lost,
      };
    })
    .filter((d): d is NonNullable<typeof d> => d !== null);

  return {
    stages,
    window,
    origin,
    uncoveredStageCount: stages.filter((stage) => stage.count === null).length,
    ...(dropoffs.length > 0 ? { dropoffs } : {}),
  };
}

/** 帕累托阈值：累计占比达到 80% 视为主要成因 */
export const PARETO_THRESHOLD = 0.8;

/** 按"阶段 + 错误分类"分组的中间态 */
interface ErrorGroup {
  label: string;
  stage?: FailureStage;
  ownershipParty?: OwnershipParty;
  count: number;
  sessions: Set<string>;
  hours: number[];
}

const FAILURE_STAGES: FailureStage[] = ["search", "price_verify", "order"];
const OWNERSHIP_PARTIES: OwnershipParty[] = ["supplier", "platform", "pending"];

const asFailureStage = (value: string | undefined): FailureStage | undefined =>
  value !== undefined && (FAILURE_STAGES as string[]).includes(value)
    ? (value as FailureStage)
    : undefined;

const asOwnershipParty = (
  value: string | undefined,
): OwnershipParty | undefined =>
  value !== undefined && (OWNERSHIP_PARTIES as string[]).includes(value)
    ? (value as OwnershipParty)
    : undefined;

/**
 * 计算失败与不准原因分布（含帕累托累计占比）。
 *
 * 分组键为 `阶段 + 错误分类`：同一错误码在不同阶段含义不同
 * （例如超时既可能发生在查价也可能发生在验价），合并会掩盖卡点位置。
 */
export function computeErrorDistribution(
  records: NormalizedRecord[],
  window: TimeWindow,
  origin: DataOrigin,
  paretoThreshold = PARETO_THRESHOLD,
): ErrorDistributionModel {
  const events = byKind(records, "failure_event");
  const grouped = new Map<string, ErrorGroup & { code: string }>();

  for (const event of events) {
    const code = event.dimensions.errorCode ?? "UNKNOWN";
    const stage = asFailureStage(event.dimensions.stage);
    const key = `${stage ?? "unknown"}::${code}`;

    const entry =
      grouped.get(key) ??
      ({
        code,
        label: event.dimensions.errorLabel ?? code,
        count: 0,
        sessions: new Set<string>(),
        hours: [],
        ...(stage ? { stage } : {}),
        ...(asOwnershipParty(event.dimensions.ownershipParty)
          ? {
              ownershipParty: asOwnershipParty(
                event.dimensions.ownershipParty,
              ) as OwnershipParty,
            }
          : {}),
      } as ErrorGroup & { code: string });

    // 按权重累加：抽样源的分类计数与占比才有总体代表性
    entry.count += eventWeight(event);

    // 影响会话数：同一会话链路内的同类事件只计 1
    const sessionRef = event.dimensions.sessionRef ?? event.refNo;
    if (sessionRef) entry.sessions.add(sessionRef);

    if (typeof event.fields.hours === "number") {
      entry.hours.push(event.fields.hours);
    }

    grouped.set(key, entry);
  }

  const totalCount = sumEventWeights(events);

  const sorted = [...grouped.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.code.localeCompare(b.code) ||
      (a.stage ?? "").localeCompare(b.stage ?? ""),
  );

  let cumulative = 0;
  const rows: ErrorDistributionRow[] = sorted.map((entry) => {
    const share = ratio(entry.count, totalCount) ?? 0;
    cumulative += share;

    const row: ErrorDistributionRow = {
      code: entry.code,
      label: entry.label,
      // 权重可能为非整数，计数对外展示前取整；占比仍用未取整值计算
      count: Math.round(entry.count),
      share: round(share, 4),
      cumulativeShare: round(cumulative, 4),
    };

    if (entry.stage) row.stage = entry.stage;
    if (entry.ownershipParty) row.ownershipParty = entry.ownershipParty;
    if (entry.sessions.size > 0) row.affectedSessions = entry.sessions.size;
    if (entry.hours.length > 0) {
      const avg = mean(entry.hours);
      row.avgResolutionHours = avg === null ? null : round(avg, 2);
    }

    return row;
  });

  const paretoCutCount = rows.findIndex(
    (row) => row.cumulativeShare >= paretoThreshold,
  );

  return {
    definition: getDerivedDefinition("errorDistribution"),
    rows,
    totalCount: Math.round(totalCount),
    paretoCutCount: paretoCutCount === -1 ? rows.length : paretoCutCount + 1,
    paretoThreshold,
    window,
    origin,
  };
}

/** 找出漏斗卡点：转化率最低的那个阶段 */
export function findFunnelBottleneck(funnel: FunnelModel): {
  key?: string;
  label: string;
} {
  // 未被数据源覆盖的阶段（count/rate 为 null）不参与卡点判定，
  // 否则会把"没接通"误报成"转化率为 0 的瓶颈"
  const candidates = funnel.stages
    .slice(1)
    .filter((stage) => stage.rateFromPrevious !== null);
  if (candidates.length === 0) {
    return { label: "数据不足，无法判定卡点" };
  }

  const worst = candidates.reduce((acc, stage) =>
    (stage.rateFromPrevious as number) < (acc.rateFromPrevious as number)
      ? stage
      : acc,
  );

  const worstRate = worst.rateFromPrevious as number;
  if (worstRate >= 1) {
    return { label: "各环节无流失" };
  }

  return {
    key: worst.key,
    label: `${worst.label}（环节转化率 ${round(worstRate * 100, 1)}%）`,
  };
}

/** 计算某序列的均值，供报告摘要引用 */
export function meanOfTrend(series: TrendSeriesModel): NullableNumber {
  return meanOfNullable(series.points.map((p) => p.value));
}
