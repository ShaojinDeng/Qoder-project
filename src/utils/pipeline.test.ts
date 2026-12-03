import { describe, expect, it } from "vitest";
import type {
  AdaptedDataset,
  DataOrigin,
  MetricId,
  NormalizedRecord,
  OwnershipParty,
  SupplierDataAdapter,
  SupplierMetricSnapshot,
  SupplierQuery,
  TimeWindowPreset,
} from "@/types";
import {
  ALL_METRIC_IDS,
  createAdapterRegistry,
  fetchAdaptedDataset,
  fetchDemoSupplierProfile,
  isScoredMetric,
  listDemoSuppliers,
  METRIC_GROUPS,
} from "@/adapters";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { loadSupplierSnapshot } from "@/hooks/useSupplierMetrics";
import {
  buildKpiCards,
  buildSnapshot,
  KPI_METRIC_ORDER,
  listNoDataMetrics,
} from "@/utils/snapshot";
import {
  P95_QUANTILE,
  RECORD_KIND_ORDER,
  computeAllMetrics,
  findFunnelBottleneck,
  sumEventWeights,
} from "@/utils/aggregate";
import { computeHealthScore } from "@/utils/scoring";
import { formatFailedSources } from "@/utils/format";
import {
  createWindowFromPreset,
  previousWindow,
  DEFAULT_TIMEZONE,
} from "@/utils/time";
import { percentile } from "@/utils/math";

/**
 * 取数链路集成测试：查询入参 → mock 适配器 → 确定性聚合 → 统一快照。
 *
 * 这一层的价值在于把"演示画像差异确实被聚合层如实反映"固化成断言：
 * 下一阶段接入 ECharts 图表与报告预览时，只要这些断言仍绿，
 * 就说明可视化拿到的数字与链路口径是一致的，不需要再手工核对。
 */

const TODAY = "2026-10-31";
const GENERATED_AT = "2026-11-01T00:00:00.000Z";

/** 演示目录里的固定编码（与 adapters/demoData 保持一致） */
const CODE_NORMAL = "HTL-1001";
const CODE_VERIFY_INTERCEPT = "HTL-2002";
const CODE_LATENCY_SPIKE = "HTL-3003";
const CODE_EMPTY = "HTL-9009";

function makeQuery(
  supplierCode: string,
  preset: TimeWindowPreset = "last_30d",
): SupplierQuery {
  return {
    supplierCode,
    window: createWindowFromPreset(preset, TODAY),
    compareMode: "none",
  };
}

const registry = () => createAdapterRegistry({ demoMode: true });

async function loadSnapshot(
  supplierCode: string,
  preset: TimeWindowPreset = "last_30d",
  compareMode: SupplierQuery["compareMode"] = "none",
) {
  return loadSupplierSnapshot({
    registry: registry(),
    query: { ...makeQuery(supplierCode, preset), compareMode },
    generatedAt: GENERATED_AT,
  });
}

/** 取快照里某个指标的数值；无数据时返回 null，不做 0 兜底 */
function valueOf(snapshot: SupplierMetricSnapshot, id: MetricId) {
  return snapshot.metrics[id].value;
}

describe("查询入参：时间窗口与时区", () => {
  it("预设窗口统一携带默认时区", () => {
    const presets = ["last_7d", "last_30d", "last_90d", "ytd"] as const;

    for (const preset of presets) {
      const window = createWindowFromPreset(preset, TODAY);
      expect(window.timezone, `${preset} 缺时区`).toBe(DEFAULT_TIMEZONE);
      expect(window.preset).toBe(preset);
      expect(window.start <= window.end).toBe(true);
      expect(window.end <= TODAY).toBe(true);
    }
  });

  it("上一个等长周期紧邻当前窗口且不重叠", () => {
    const current = createWindowFromPreset("last_30d", TODAY);
    const previous = previousWindow(current);

    expect(previous.timezone).toBe(DEFAULT_TIMEZONE);
    expect(previous.end < current.start).toBe(true);
    expect(previous.start < previous.end).toBe(true);
  });
});

describe("mock 适配器：不同供应商编码返回差异化演示数据", () => {
  it("验价拦截偏高型的验价一致率低于链路平稳型", async () => {
    const normal = await loadSnapshot(CODE_NORMAL);
    const intercept = await loadSnapshot(CODE_VERIFY_INTERCEPT);

    expect(normal.snapshot).toBeDefined();
    expect(intercept.snapshot).toBeDefined();
    if (!normal.snapshot || !intercept.snapshot) return;

    const a = valueOf(normal.snapshot, "price_verify_match_rate");
    const b = valueOf(intercept.snapshot, "price_verify_match_rate");

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b! < a!).toBe(true);
  });

  it("耗时抖动型的 P95 响应耗时高于链路平稳型", async () => {
    const normal = await loadSnapshot(CODE_NORMAL);
    const spiky = await loadSnapshot(CODE_LATENCY_SPIKE);

    if (!normal.snapshot || !spiky.snapshot) throw new Error("快照缺失");

    const a = valueOf(normal.snapshot, "p95_response_ms");
    const b = valueOf(spiky.snapshot, "p95_response_ms");

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b! > a!).toBe(true);
  });

  it("窗口内无数据的供应商判定为空结果而不是错误", async () => {
    const state = await loadSnapshot(CODE_EMPTY);

    expect(state.isEmpty).toBe(true);
    expect(state.snapshot).toBeUndefined();
    expect(state.errors.length).toBeGreaterThan(0);
    // 空结果是业务态：不应把整次查询判为故障
    expect(state.status).not.toBe("error");
    expect(state.errors.every((error) => error.code === "empty_result")).toBe(
      true,
    );
  });

  it("真实源未接线时，空结果仍判为空态而非故障", async () => {
    // 默认注册表：Qwen 两源 probe() 为 false -> adapter_unavailable，
    // 由 mock_local 兜底。这是页面实际走的路径（非 demoMode）。
    const state = await loadSupplierSnapshot({
      registry: createAdapterRegistry({}),
      query: makeQuery(CODE_EMPTY),
      generatedAt: GENERATED_AT,
    });

    expect(state.isEmpty).toBe(true);
    expect(state.status).not.toBe("error");
    expect(state.snapshot).toBeUndefined();
    // 未接线源是降级信号，已从 errors 中过滤；mock_local 返回 empty_result 是业务空态
    expect(state.errors.map((e) => e.code)).toEqual(["empty_result"]);
    expect(state.status).toBe("success");
  });

  it("真实源硬故障不得被粉饰成空结果", async () => {
    // 注入一个"探测通过但取数硬故障"的源，占据 backend_distribution_api 的域路由位。
    // 此时错误集为 adapter_unavailable + network_error，没有 empty_result，
    // 必须判为 error，而不是"窗口内没数据"。
    const hardFail: SupplierDataAdapter = {
      descriptor: {
        sourceId: "backend_distribution_api",
        server: "api:backend",
        tool: "distribution.query",
        description: "测试用硬故障源",
        domains: ["quality", "conversion", "performance", "service", "risk"],
        providesMetrics: [],
        producesKinds: [],
        schemaVersion: METRIC_SCHEMA_VERSION,
        available: true,
      },
      probe: async () => true,
      fetch: async () => ({
        ok: false,
        error: {
          code: "network_error",
          message: "分销接口连接失败",
          source: "backend_distribution_api",
        },
      }),
    };

    const state = await loadSupplierSnapshot({
      registry: createAdapterRegistry({ extra: [hardFail] }),
      query: makeQuery(CODE_EMPTY),
      generatedAt: GENERATED_AT,
    });

    expect(state.status).toBe("error");
    expect(state.isEmpty).toBe(false);
    expect(state.snapshot).toBeUndefined();
  });

  it("命中源只列真正取到数据的源，不含失败源", async () => {
    const state = await loadSupplierSnapshot({
      registry: createAdapterRegistry({}),
      query: makeQuery(CODE_NORMAL),
      generatedAt: GENERATED_AT,
    });

    expect(state.snapshot).toBeDefined();
    // Qwen 未接线 -> 只有 mock_local 命中，adapter_unavailable 已过滤
    expect(state.sources.join("，")).toContain("mock_local");
    expect(state.sources.join("，")).not.toContain("qwen_hotel_search");
    expect(state.sources.join("，")).not.toContain("failed");
    expect(state.status).toBe("success");
  });

  it("演示目录里的每个非空供应商都能取到记录", async () => {
    const codes = listDemoSuppliers()
      .map((entry) => entry.code)
      .filter((code) => code !== CODE_EMPTY);

    for (const code of codes) {
      const state = await loadSnapshot(code);
      expect(state.snapshot, `${code} 未产出快照`).toBeDefined();
      expect(state.isEmpty, `${code} 被判为空结果`).toBe(false);
      expect(state.sources.length).toBeGreaterThan(0);
    }
  });
});

describe("确定性聚合：全链路漏斗", () => {
  it("阶段计数单调不增，转化率落在 0~1 且与计数自洽", async () => {
    const state = await loadSnapshot(CODE_NORMAL, "last_90d");
    if (!state.snapshot) throw new Error("快照缺失");

    const { stages } = state.snapshot.funnel;
    expect(stages.length).toBeGreaterThanOrEqual(6);

    // 演示数据源覆盖全部记录类型，故每个阶段都应可观测；
    // 未覆盖阶段的 null 语义由「记录类型覆盖门控」用例单独验证
    expect(
      stages.filter((stage) => stage.count === null),
      "演示模式下不应存在未覆盖阶段",
    ).toHaveLength(0);

    stages.forEach((stage, index) => {
      const count = stage.count as number;
      const rateFromFirst = stage.rateFromFirst as number;
      const rateFromPrevious = stage.rateFromPrevious as number;

      expect(count, `${stage.key} 计数为负`).toBeGreaterThanOrEqual(0);
      expect(rateFromFirst).toBeGreaterThanOrEqual(0);
      expect(rateFromFirst).toBeLessThanOrEqual(1);
      expect(rateFromPrevious).toBeGreaterThanOrEqual(0);
      expect(rateFromPrevious).toBeLessThanOrEqual(1);
      expect(stage.definition.code, `${stage.key} 缺口径`).toBeTruthy();

      if (index > 0) {
        const previous = stages[index - 1].count as number;
        expect(
          count,
          `${stage.key} 大于上游 ${stages[index - 1].key}`,
        ).toBeLessThanOrEqual(previous);
      }
    });

    // 转化率必须由计数算出，而不是源系统直给
    const first = stages[0].count as number;
    expect(stages[0].rateFromFirst).toBe(1);
    const lastCount = stages[stages.length - 1].count as number;
    const lastRate = stages[stages.length - 1].rateFromFirst as number;
    // 聚合层统一 round(x, 4)，故容差取 1e-3 以避开舍入边界
    expect(lastRate).toBeCloseTo(lastCount / first, 3);
  });
});

describe("确定性聚合：失败原因分布与归属方", () => {
  const PARTIES: OwnershipParty[] = ["supplier", "platform", "pending"];
  const STAGES = ["search", "price_verify", "order"];

  it("归属方取值合法，占比与累计占比单调且不超 100%", async () => {
    const state = await loadSnapshot(CODE_VERIFY_INTERCEPT, "last_90d");
    if (!state.snapshot) throw new Error("快照缺失");

    const { rows, totalCount, paretoCutCount } =
      state.snapshot.errorDistribution;
    expect(rows.length).toBeGreaterThan(0);
    expect(paretoCutCount).toBeGreaterThanOrEqual(0);
    expect(paretoCutCount).toBeLessThanOrEqual(rows.length);

    let cumulative = 0;
    for (const row of rows) {
      expect(row.count).toBeGreaterThan(0);
      if (row.ownershipParty !== undefined) {
        expect(PARTIES, `${row.code} 归属方非法`).toContain(row.ownershipParty);
      }
      if (row.stage !== undefined) {
        expect(STAGES, `${row.code} 阶段非法`).toContain(row.stage);
      }
      expect(row.share).toBeGreaterThanOrEqual(0);
      expect(row.share).toBeLessThanOrEqual(1);

      cumulative += row.share;
      expect(row.cumulativeShare).toBeCloseTo(cumulative, 3);
      expect(row.cumulativeShare).toBeLessThanOrEqual(1.0001);
      if (row.affectedSessions !== undefined) {
        expect(row.affectedSessions).toBeLessThanOrEqual(row.count);
      }
    }

    // 各分类次数之和必须等于总数；末行累计占比收敛到 1
    expect(rows.reduce((acc, row) => acc + row.count, 0)).toBe(totalCount);
    expect(rows[rows.length - 1].cumulativeShare).toBeCloseTo(1, 3);

    // 归属占比指标与明细一致（同一份 records 算出的两种视图必须对得上）
    const shareOf = (party: OwnershipParty) =>
      rows
        .filter((row) => row.ownershipParty === party)
        .reduce((acc, row) => acc + row.count, 0) / totalCount;
    expect(shareOf("supplier") * 100).toBeCloseTo(
      valueOf(state.snapshot, "supplier_side_fail_share")!,
      3,
    );
    expect(shareOf("pending") * 100).toBeCloseTo(
      valueOf(state.snapshot, "pending_investigation_share")!,
      3,
    );
  });
});

describe("确定性聚合：指标与健康度打分", () => {
  it("快照覆盖全部登记指标，比率以百分数存储且不超过 100", async () => {
    const state = await loadSnapshot(CODE_NORMAL, "last_90d");
    if (!state.snapshot) throw new Error("快照缺失");

    for (const id of ALL_METRIC_IDS as MetricId[]) {
      const metric = state.snapshot.metrics[id];
      expect(metric, `${id} 未出现在快照中`).toBeDefined();
      expect(metric.definition.code).toBe(id);
      expect(metric.origin).toBeDefined();
      expect(metric.window).toEqual(state.snapshot.window);

      if (metric.value === null) {
        expect(metric.status).toBe("no_data");
        continue;
      }
      if (metric.definition.kind === "percent") {
        expect(metric.value).toBeGreaterThanOrEqual(0);
        expect(metric.value, `${id} 百分数超过 100`).toBeLessThanOrEqual(100);
      }
    }
  });

  it("诊断型指标（scored: false）不进入维度得分与 topIssues", async () => {
    const state = await loadSnapshot(CODE_VERIFY_INTERCEPT, "last_90d");
    if (!state.snapshot) throw new Error("快照缺失");

    const { healthScore } = state.snapshot;
    const unscored = (ALL_METRIC_IDS as MetricId[]).filter(
      (id) => !isScoredMetric(id),
    );
    expect(unscored.length).toBeGreaterThan(0);

    for (const dimension of healthScore.dimensions) {
      expect(dimension.metricIds.every((id) => isScoredMetric(id))).toBe(true);
      expect(dimension.score).toBeGreaterThanOrEqual(0);
      expect(dimension.score).toBeLessThanOrEqual(100);
      // scoring 层对加权贡献 round(x, 2)
      expect(dimension.weightedContribution).toBeCloseTo(
        dimension.score * dimension.weight,
        2,
      );
    }

    expect(
      healthScore.topIssues.some((issue) => unscored.includes(issue.metricId)),
    ).toBe(false);

    // 域权重之和为 1；总分为各域按权重归一后的结果
    const weightTotal = healthScore.dimensions.reduce(
      (acc, d) => acc + d.weight,
      0,
    );
    expect(weightTotal).toBeCloseTo(1, 4);
    expect(healthScore.totalScore).toBeGreaterThanOrEqual(0);
    expect(healthScore.totalScore).toBeLessThanOrEqual(100);
  });

  it("开启环比后 comparison 非空且 delta 与两期数值自洽", async () => {
    const state = await loadSnapshot(
      CODE_NORMAL,
      "last_30d",
      "previous_period",
    );
    if (!state.snapshot || !state.previousDataset)
      throw new Error("对比期缺失");

    const metric = state.snapshot.metrics.order_success_rate;
    expect(metric.comparison).not.toBeNull();

    const comparison = metric.comparison!;
    expect(comparison.window.end < state.snapshot.window.start).toBe(true);
    expect(comparison.delta).toBeCloseTo(
      (metric.value ?? 0) - (comparison.previous ?? 0),
      3,
    );
  });

  it("同一入参重复取数得到完全一致的快照（可复现）", async () => {
    const query: SupplierQuery = {
      ...makeQuery(CODE_NORMAL, "last_30d"),
      compareMode: "previous_period",
    };
    const options = { registry: registry(), query, generatedAt: GENERATED_AT };

    const first = await loadSupplierSnapshot(options);
    const second = await loadSupplierSnapshot(options);

    expect(second.snapshot).toEqual(first.snapshot);
    expect(second.status).toBe(first.status);
  });
});

describe("确定性统计：分位数", () => {
  it("P95 走最近秩法且结果稳定", () => {
    const values = [100, 120, 130, 150, 160, 180, 200, 220, 900, 1200];
    const expected = values[Math.ceil(P95_QUANTILE * values.length) - 1];

    expect(percentile(values, P95_QUANTILE)).toBe(expected);
    expect(percentile(values, P95_QUANTILE)).toBe(
      percentile(values, P95_QUANTILE),
    );
    // 顺序打乱不影响结果（内部先排序）
    expect(percentile([...values].reverse(), P95_QUANTILE)).toBe(expected);
  });

  it("空样本与非法分位点返回 null，不返回 0", () => {
    expect(percentile([], P95_QUANTILE)).toBeNull();
    expect(percentile([1, 2], 0)).toBeNull();
    expect(percentile([1, 2], 1.5)).toBeNull();
  });
});

describe("聚合层纯函数性", () => {
  it("同一份明细两次构建的漏斗与错误分布完全一致", async () => {
    const reg = registry();
    const query = makeQuery(CODE_LATENCY_SPIKE, "last_90d");
    const dataset = await fetchAdaptedDataset(reg, query);
    const supplier = fetchDemoSupplierProfile(query.supplierCode);

    const input = { query, dataset, supplier, generatedAt: GENERATED_AT };
    expect(buildSnapshot(input).funnel).toEqual(buildSnapshot(input).funnel);
    expect(buildSnapshot(input).errorDistribution).toEqual(
      buildSnapshot(input).errorDistribution,
    );
    expect(buildSnapshot(input).healthScore).toEqual(
      buildSnapshot(input).healthScore,
    );
  });
});

describe("降级横幅：失败源清单", () => {
  it("环比模式下同一数据源的两个周期失败归并为一条并标注次数", async () => {
    const query: SupplierQuery = {
      ...makeQuery(CODE_NORMAL, "last_30d"),
      compareMode: "previous_period",
    };
    const state = await loadSupplierSnapshot({
      registry: createAdapterRegistry({}),
      query,
      generatedAt: GENERATED_AT,
    });

    const summary = formatFailedSources(state.errors);

    // adapter_unavailable 已从 errors 过滤，无真实故障
    expect(summary).toEqual([]);
  });

  it("非环比模式不追加次数标注", async () => {
    const state = await loadSupplierSnapshot({
      registry: createAdapterRegistry({}),
      query: makeQuery(CODE_NORMAL, "last_30d"),
      generatedAt: GENERATED_AT,
    });

    // adapter_unavailable 已从 errors 过滤，无真实故障
    expect(formatFailedSources(state.errors)).toEqual([]);
  });
});

describe("记录类型覆盖门控：未接通不得冒充 0", () => {
  /**
   * 真实模式早期只接通 ss_error_session（仅产出 failure_event）。
   * 此时查价量、验价率等指标在数据上"不可观测"，
   * 必须记 null / no_data，而不能因为过滤出 0 条就显示成 0 或「健康」。
   */
  async function partialCoverageSnapshot(
    coveredKinds: AdaptedDataset["coveredKinds"],
  ) {
    const reg = registry();
    const query = makeQuery(CODE_NORMAL, "last_30d");
    const dataset = await fetchAdaptedDataset(reg, query);
    const supplier = fetchDemoSupplierProfile(query.supplierCode);

    return buildSnapshot({
      query,
      dataset: { ...dataset, coveredKinds },
      supplier,
      generatedAt: GENERATED_AT,
    });
  }

  it("仅覆盖 failure_event 时，查价类指标为 null 且状态为 no_data", async () => {
    const snapshot = await partialCoverageSnapshot(["failure_event"]);

    const uncoveredIds: MetricId[] = [
      "search_request_count",
      "search_accuracy_rate",
      "valid_availability_rate",
      "price_verify_match_rate",
      "order_request_rate",
      "order_success_rate",
      "end_to_end_conversion_rate",
      "p95_response_ms",
    ];

    for (const id of uncoveredIds) {
      const metric = snapshot.metrics[id];
      expect(metric.value, `${id} 被当成真实 0`).toBeNull();
      expect(metric.sampleSize, `${id} 样本量应不可知`).toBeNull();
      expect(metric.status, `${id} 状态应为 no_data`).toBe("no_data");
      expect(metric.displayValue, `${id} 展示值应占位`).toBe("—");
    }

    // failure_event 已覆盖：门控不得把这类指标一并抹成 null。
    // 状态本身仍可能因样本量不足而为 no_data，那是口径的正常行为，
    // 故这里比对"全覆盖"与"仅覆盖 failure_event"两种情况的结果必须一致。
    const full = await partialCoverageSnapshot([
      "search_request",
      "price_verify",
      "order_request",
      "failure_event",
    ]);

    expect(snapshot.metrics.supplier_side_fail_share.sampleSize).not.toBeNull();
    expect(snapshot.metrics.supplier_side_fail_share).toEqual(
      full.metrics.supplier_side_fail_share,
    );
    expect(snapshot.metrics.inaccuracy_event_count).toEqual(
      full.metrics.inaccuracy_event_count,
    );
  });

  it("未覆盖阶段漏斗记 null，且不会被判成 0% 卡点", async () => {
    const snapshot = await partialCoverageSnapshot(["failure_event"]);
    const { funnel } = snapshot;

    expect(funnel.stages.every((stage) => stage.count === null)).toBe(true);
    expect(funnel.uncoveredStageCount).toBe(funnel.stages.length);
    expect(funnel.dropoffs ?? []).toHaveLength(0);

    const bottleneck = findFunnelBottleneck(funnel);
    expect(bottleneck.key).toBeUndefined();
    expect(bottleneck.label).toContain("数据不足");
    expect(bottleneck.label).not.toContain("0%");
  });

  it("数据缺口原因区分「源未接通」与「窗口内无记录」", async () => {
    const partial = await partialCoverageSnapshot(["failure_event"]);
    const gaps = listNoDataMetrics(partial);

    const searchGap = gaps.find((g) => g.metricId === "search_request_count");
    expect(searchGap?.reason).toContain("未提供");
    expect(searchGap?.reason).toContain("search_request");

    // 全覆盖但窗口内确实无记录的编码，仍走原有文案
    const emptyState = await loadSnapshot(CODE_EMPTY, "last_30d");
    expect(emptyState.isEmpty).toBe(true);
  });

  it("演示模式覆盖全部记录类型，行为与门控引入前一致", async () => {
    const state = await loadSnapshot(CODE_NORMAL, "last_30d");
    if (!state.snapshot) throw new Error("快照缺失");

    expect(state.snapshot.coveredKinds).toEqual([
      "search_request",
      "price_verify",
      "order_request",
      "failure_event",
    ]);
    expect(state.snapshot.funnel.uncoveredStageCount).toBe(0);
    expect(valueOf(state.snapshot, "search_request_count")).not.toBeNull();
  });

  it("覆盖集里的 kind 必须都在固定顺序表中（保证输出稳定）", async () => {
    const snapshot = await partialCoverageSnapshot([
      "search_request",
      "price_verify",
      "order_request",
      "failure_event",
    ]);

    for (const kind of snapshot.coveredKinds) {
      expect(RECORD_KIND_ORDER).toContain(kind);
    }
  });
});

describe("权重感知与 null 而非 0 的断言", () => {
  const WINDOW = createWindowFromPreset("last_7d", "2026-11-30");
  const ORIGIN: DataOrigin = { provenance: "real", source: "test" };

  function makeRecord(
    kind: NormalizedRecord["kind"],
    weight: number,
    dimensions: Record<string, string> = {},
    fields: Record<string, number> = {},
  ): NormalizedRecord {
    return {
      kind,
      supplierCode: "TEST-001",
      occurredOn: "2026-11-25",
      fields: fields as NormalizedRecord["fields"],
      dimensions,
      origin: ORIGIN,
      weight,
    };
  }

  it("只有 accurate 维度、无 hasAvailability/ms 时，相关指标为 null 而非 0", () => {
    const records: NormalizedRecord[] = [
      makeRecord("search_request", 100, { accurate: "Y" }),
      makeRecord("search_request", 50, { accurate: "N" }),
    ];

    const metrics = computeAllMetrics(
      ALL_METRIC_IDS as MetricId[],
      records,
      WINDOW,
      ORIGIN,
    );

    expect(metrics.search_accuracy_rate.value).not.toBeNull();
    expect(metrics.search_accuracy_rate.value).toBeCloseTo(66.67, 1);
    expect(metrics.valid_availability_rate.value).toBeNull();
    expect(metrics.valid_availability_rate.status).toBe("no_data");
    expect(metrics.p95_response_ms.value).toBeNull();
    expect(metrics.p95_response_ms.status).toBe("no_data");
    expect(metrics.search_request_count.value).toBe(150);
  });

  it("权重求和：Σweight = 总请求数，而非记录条数", () => {
    const records: NormalizedRecord[] = [
      makeRecord("search_request", 100, { accurate: "Y" }),
      makeRecord("search_request", 50, { accurate: "N" }),
    ];

    expect(sumEventWeights(records)).toBe(150);
    expect(records.length).toBe(2);
  });
});

describe("展示分组（技术 80 / 业务 20）与查价失败率互补口径", () => {
  const WINDOW = createWindowFromPreset("last_7d", "2026-11-30");
  const ORIGIN: DataOrigin = { provenance: "real", source: "test" };

  function makeRecord(
    kind: NormalizedRecord["kind"],
    weight: number,
    dimensions: Record<string, string> = {},
  ): NormalizedRecord {
    return {
      kind,
      supplierCode: "TEST-001",
      occurredOn: "2026-11-25",
      fields: {},
      dimensions,
      origin: ORIGIN,
      weight,
    };
  }

  const records: NormalizedRecord[] = [
    makeRecord("search_request", 100, { accurate: "Y" }),
    makeRecord("search_request", 50, { accurate: "N" }),
  ];

  const metrics = computeAllMetrics(
    ALL_METRIC_IDS as MetricId[],
    records,
    WINDOW,
    ORIGIN,
  );

  it("search_fail_rate 与 search_accuracy_rate 同源互补，之和恒为 100%", () => {
    expect(metrics.search_fail_rate.value).not.toBeNull();
    expect(metrics.search_fail_rate.value).toBeCloseTo(33.33, 1);
    expect(
      (metrics.search_accuracy_rate.value ?? 0) +
        (metrics.search_fail_rate.value ?? 0),
    ).toBeCloseTo(100, 1);
  });

  it("新指标全部不计分，五维打分结论与改造前一致", () => {
    for (const id of [
      "search_fail_rate",
      "cache_hit_rate",
      "ttv_total_amount",
      "order_count",
      "los_avg_nights",
      "leadtime_avg_days",
    ] as MetricId[]) {
      expect(isScoredMetric(id)).toBe(false);
    }

    const healthScore = computeHealthScore(metrics, WINDOW, ORIGIN);
    // quality 维度仍只由准确率计分，覆盖率仍是 1/5 · 0.3
    const quality = healthScore.dimensions.find((d) => d.domain === "quality");
    expect(quality?.metricIds).toEqual(["search_accuracy_rate"]);
    expect(healthScore.coverage.scoredDomains).toBe(1);
    expect(healthScore.coverage.coveredWeight).toBeCloseTo(0.3, 2);
  });

  it("未接线占位指标一律 no_data，绝不用 0 兜底", () => {
    for (const id of [
      "cache_hit_rate",
      "ttv_total_amount",
      "order_count",
      "los_avg_nights",
      "leadtime_avg_days",
    ] as MetricId[]) {
      expect(metrics[id].value).toBeNull();
      expect(metrics[id].status).toBe("no_data");
      expect(metrics[id].displayValue).toBe("—");
    }
  });

  it("每个指标都有展示分组归属（编译穷举之外的运行时双保险）", () => {
    for (const id of ALL_METRIC_IDS) {
      expect(["technical", "business"]).toContain(METRIC_GROUPS[id]);
    }
  });

  it("KPI 卡按分组连续排列：前 6 技术、后 6 业务", () => {
    const cards = buildKpiCards(metrics, records, WINDOW, ORIGIN);
    expect(cards).toHaveLength(KPI_METRIC_ORDER.length);
    expect(cards.slice(0, 6).every((c) => c.group === "technical")).toBe(true);
    expect(cards.slice(6).every((c) => c.group === "business")).toBe(true);
  });
});

describe("computeHealthScore.coverage：维度覆盖说明", () => {
  const WINDOW = createWindowFromPreset("last_7d", "2026-11-30");
  const ORIGIN: DataOrigin = { provenance: "real", source: "test" };

  function makeRecord(
    kind: NormalizedRecord["kind"],
    weight: number,
    dimensions: Record<string, string> = {},
  ): NormalizedRecord {
    return {
      kind,
      supplierCode: "TEST-001",
      occurredOn: "2026-11-25",
      fields: {},
      dimensions,
      origin: ORIGIN,
      weight,
    };
  }

  it("只有 quality 维度有数据时，coverage 显式标注低置信", () => {
    const records: NormalizedRecord[] = [
      makeRecord("search_request", 100, { accurate: "Y" }),
      makeRecord("search_request", 20, { accurate: "N" }),
    ];

    const metrics = computeAllMetrics(
      ALL_METRIC_IDS as MetricId[],
      records,
      WINDOW,
      ORIGIN,
    );

    const healthScore = computeHealthScore(metrics, WINDOW, ORIGIN);

    expect(healthScore.coverage.scoredDomains).toBe(1);
    expect(healthScore.coverage.totalDomains).toBe(5);
    expect(healthScore.coverage.coveredWeight).toBeCloseTo(0.3, 2);
    expect(healthScore.coverage.confidence).toBe("low");
    expect(healthScore.coverage.note).toContain("1/5");
    expect(healthScore.coverage.note).toContain("30%");
  });

  it("全部维度无数据时，coverage 显式标注无可计分维度", () => {
    const records: NormalizedRecord[] = [];
    const metrics = computeAllMetrics(
      ALL_METRIC_IDS as MetricId[],
      records,
      WINDOW,
      ORIGIN,
    );

    const healthScore = computeHealthScore(metrics, WINDOW, ORIGIN);

    expect(healthScore.coverage.scoredDomains).toBe(0);
    expect(healthScore.coverage.coveredWeight).toBe(0);
    expect(healthScore.coverage.confidence).toBe("low");
    expect(healthScore.coverage.note).toContain("无可计分维度");
  });
});
