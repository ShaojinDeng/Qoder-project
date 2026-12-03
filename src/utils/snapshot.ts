import type {
  AdaptedDataset,
  DataOrigin,
  KpiCardModel,
  MetricId,
  MetricValue,
  NormalizedRecord,
  SupplierMetricSnapshot,
  SupplierProfile,
  SupplierQuery,
  TrendSeriesModel,
} from "@/types";
import { ALL_METRIC_IDS, METRIC_GROUPS } from "@/adapters";
import {
  computeAllMetrics,
  computeErrorDistribution,
  computeFunnel,
  computeTrendSeries,
  isMetricCovered,
  type RecordKindCoverage,
  toCoverage,
  uncoveredReason,
} from "./aggregate";
import { computeHealthScore } from "./scoring";
import { previousWindow } from "./time";

/**
 * 快照构建：把 AdaptedDataset 组装为 SupplierMetricSnapshot。
 *
 * 这是"取数"与"渲染"之间唯一的桥梁：
 * 组件与报告都只消费快照，不再接触 NormalizedRecord。
 * 全流程确定性——同一份 records + 同一个 window 永远得到同一个快照。
 */

/**
 * 看板顶部 KPI 卡片顺序（可在此调整，不要在组件里重排）。
 *
 * 按展示分组连续排列（技术指标 → 业务表现），看板与报告的
 * 「核心指标」章节都直接沿用这个顺序，分组归属由 METRIC_GROUPS 盖章。
 */
export const KPI_METRIC_ORDER: MetricId[] = [
  // 技术指标（展示权重 80%）
  "search_request_count",
  "search_accuracy_rate",
  "search_fail_rate",
  "price_verify_match_rate",
  "cache_hit_rate",
  "p95_response_ms",
  // 业务表现（展示权重 20%，订单源未接线，no_data 占位）
  "ttv_total_amount",
  "order_count",
  "los_avg_nights",
  "leadtime_avg_days",
  "order_success_rate",
  "end_to_end_conversion_rate",
];

/** 趋势图默认展示的指标 */
export const TREND_METRIC_IDS: MetricId[] = [
  "search_request_count",
  "search_accuracy_rate",
  "order_success_rate",
  "p95_response_ms",
];

/** 按时间窗口过滤记录 */
export function filterByWindow(
  records: NormalizedRecord[],
  window: { start: string; end: string },
): NormalizedRecord[] {
  return records.filter(
    (r) => r.occurredOn >= window.start && r.occurredOn <= window.end,
  );
}

export interface BuildSnapshotInput {
  query: SupplierQuery;
  dataset: AdaptedDataset;
  supplier: SupplierProfile;
  /** 上一周期的明细，用于环比；不传则 comparison 为 null */
  previousDataset?: AdaptedDataset;
  /** 生成时间；由调用方传入以保证可测试性 */
  generatedAt: string;
}

/** 构建看板数据快照 */
export function buildSnapshot(
  input: BuildSnapshotInput,
): SupplierMetricSnapshot {
  const { query, dataset, supplier, previousDataset, generatedAt } = input;
  const { window } = query;
  const origin = dataset.origin;

  const records = filterByWindow(dataset.records, window);

  // 已接通源的记录类型覆盖：未覆盖的指标/漏斗阶段记 no_data，而不是 0
  const coverage = toCoverage(dataset.coveredKinds);
  const previousCoverage = previousDataset
    ? toCoverage(previousDataset.coveredKinds)
    : undefined;

  const previousRecords = previousDataset
    ? filterByWindow(previousDataset.records, previousWindow(window))
    : undefined;

  const metrics = computeAllMetrics(
    ALL_METRIC_IDS,
    records,
    window,
    origin,
    previousRecords,
    coverage,
    previousCoverage,
  );

  const kpiCards = buildKpiCards(metrics, records, window, origin, coverage);
  const trends = TREND_METRIC_IDS.map((id) =>
    computeTrendSeries(id, records, window, origin, coverage),
  );

  const funnel = computeFunnel(records, window, origin, coverage);
  const errorDistribution = computeErrorDistribution(records, window, origin);
  const healthScore = computeHealthScore(metrics, window, origin);

  return {
    supplier,
    window,
    metrics,
    kpiCards,
    funnel,
    trends,
    errorDistribution,
    healthScore,
    generatedAt,
    origin,
    coveredKinds: [...dataset.coveredKinds],
  };
}

/** 构建 KPI 卡片（含 sparkline） */
export function buildKpiCards(
  metrics: Record<MetricId, MetricValue>,
  records: NormalizedRecord[],
  window: SupplierQuery["window"],
  origin: DataOrigin,
  coverage: RecordKindCoverage = null,
): KpiCardModel[] {
  return KPI_METRIC_ORDER.map((id, index) => {
    const metric = metrics[id];
    const series: TrendSeriesModel = computeTrendSeries(
      id,
      records,
      window,
      origin,
      coverage,
    );

    return {
      metric,
      title: metric.definition.name,
      // caption 必须来自口径说明，不得另行编写
      caption: metric.definition.formula,
      sparkline: series.points,
      order: index,
      // 展示分组在快照层盖章，渲染层只筛选不归类
      group: METRIC_GROUPS[id],
    };
  });
}

/** 快照是否含演示数据 */
export function snapshotHasDemoData(snapshot: SupplierMetricSnapshot): boolean {
  return (
    snapshot.origin.provenance === "demo" ||
    snapshot.origin.provenance === "mixed"
  );
}

/** 快照中无数据的指标，用于报告的"数据缺口"说明 */
export function listNoDataMetrics(
  snapshot: SupplierMetricSnapshot,
): { metricId: MetricId; reason: string }[] {
  const coverage = toCoverage(snapshot.coveredKinds);

  return (Object.keys(snapshot.metrics) as MetricId[])
    .map((metricId) => {
      const metric = snapshot.metrics[metricId];
      if (metric.status !== "no_data") return null;

      const minSample = metric.definition.thresholds?.minSample;
      let reason: string;

      if (metric.value === null && metric.sampleSize === null) {
        // 先区分"源没接通"与"接通了但窗口内没记录"，避免误导外部复盘
        reason = isMetricCovered(metricId, coverage)
          ? "统计窗口内无对应明细记录"
          : uncoveredReason(metricId, coverage);
      } else if (metric.value === null) {
        reason = "明细记录存在，但缺少可计算该指标的字段";
      } else if (minSample !== undefined && metric.sampleSize !== null) {
        reason = `样本量 ${metric.sampleSize} 低于评级下限 ${minSample}`;
      } else {
        reason = "数据缺失";
      }

      return { metricId, reason };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}
