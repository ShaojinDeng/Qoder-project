import { describe, expect, it } from "vitest";
import type { MetricId, SupplierQuery } from "@/types";
import {
  ALL_METRIC_IDS,
  DEMO_DATA_TAG,
  createAdapterRegistry,
  fetchAdaptedDataset,
  fetchDemoSupplierProfile,
  getMetricDefinition,
  isDemoOrigin,
} from "@/adapters";
import { createWindowFromPreset, previousWindow } from "@/utils/time";
import {
  buildSnapshot,
  listNoDataMetrics,
  snapshotHasDemoData,
} from "@/utils/snapshot";
import { buildReport } from "@/utils/report/buildReport";
import { renderReportMarkdown } from "@/utils/report/exportMarkdown";
import { renderReportPrintHtml } from "@/utils/report/exportPrint";
import { safeDivide } from "@/utils/math";
import { NO_DATA_TEXT, formatMetricValue } from "@/utils/format";

/**
 * 冒烟测试：把 SPEC.md 的三条硬规范变成可执行的断言。
 *
 * 固定供应商编码 + 固定窗口 + 固定生成时间 -> 结果必须完全可复现，
 * 因为演示数据走种子 LCG，聚合与报告层都是纯函数。
 */

/** 演示供应商 A（链路平稳型），编码见 adapters/demoData 的演示目录 */
const SUPPLIER_CODE = "HTL-1001";
const TODAY = "2026-10-31";
const GENERATED_AT = "2026-11-01T00:00:00.000Z";

function makeQuery(): SupplierQuery {
  return {
    supplierCode: SUPPLIER_CODE,
    window: createWindowFromPreset("last_90d", TODAY),
    compareMode: "previous_period",
  };
}

async function makeSnapshot() {
  const query = makeQuery();
  const registry = createAdapterRegistry({ demoMode: true });
  const dataset = await fetchAdaptedDataset(registry, query);
  const previousDataset = await fetchAdaptedDataset(registry, {
    ...query,
    window: previousWindow(query.window),
  });

  const snapshot = buildSnapshot({
    query,
    dataset,
    previousDataset,
    supplier: fetchDemoSupplierProfile(SUPPLIER_CODE),
    generatedAt: GENERATED_AT,
  });

  return { query, dataset, snapshot };
}

describe("规范一：数值计算确定性", () => {
  it("同一入参两次构建的快照完全一致", async () => {
    const first = await makeSnapshot();
    const second = await makeSnapshot();

    // generatedAt 由入参固定，故整棵快照可深度比较
    expect(second.snapshot).toEqual(first.snapshot);
  });

  it("演示数据由种子决定，同种子必得同结果", async () => {
    const registry = createAdapterRegistry({ demoMode: true });
    const query = makeQuery();

    const a = await fetchAdaptedDataset(registry, query);
    const b = await fetchAdaptedDataset(registry, query);

    expect(a.records).toEqual(b.records);
    expect(a.records.length).toBeGreaterThan(0);
  });

  it("除法分母为 0 时返回 null，不退化成 0", () => {
    expect(safeDivide(10, 0)).toBeNull();
    expect(safeDivide(0, 0)).toBeNull();
    expect(safeDivide(Number.NaN, 5)).toBeNull();
    expect(safeDivide(10, 4)).toBe(2.5);
  });

  it("无数据渲染为占位符，绝不渲染成 0", () => {
    expect(formatMetricValue(null, "percent")).toBe(NO_DATA_TEXT);
    expect(formatMetricValue(0, "percent")).not.toBe(NO_DATA_TEXT);
  });
});

describe("规范二：指标必须带口径", () => {
  it("口径注册表覆盖全部 MetricId，且字段完整", () => {
    expect(ALL_METRIC_IDS.length).toBeGreaterThan(0);

    for (const id of ALL_METRIC_IDS as MetricId[]) {
      const definition = getMetricDefinition(id);

      expect(definition.code, `${id} 的 code 应与 MetricId 一致`).toBe(id);
      expect(definition.name.trim().length, `${id} 缺中文名`).toBeGreaterThan(
        0,
      );
      expect(
        definition.formula.trim().length,
        `${id} 缺计算公式`,
      ).toBeGreaterThan(0);
      expect(
        definition.scope.trim().length,
        `${id} 缺统计范围`,
      ).toBeGreaterThan(0);
      expect(definition.source.trim().length, `${id} 缺数据源`).toBeGreaterThan(
        0,
      );
      expect(
        definition.version.trim().length,
        `${id} 缺口径版本`,
      ).toBeGreaterThan(0);
      expect(definition.unit, `${id} 缺单位`).toBeDefined();

      // 比率型必须写清分子分母，否则口径无法被质疑时自证
      if (definition.kind === "percent" || definition.kind === "ratio") {
        expect(definition.numerator, `${id} 比率型缺分子口径`).toBeTruthy();
        expect(definition.denominator, `${id} 比率型缺分母口径`).toBeTruthy();
      }
    }
  });

  it("快照中每个指标都携带 definition", async () => {
    const { snapshot } = await makeSnapshot();

    for (const id of ALL_METRIC_IDS as MetricId[]) {
      const metric = snapshot.metrics[id];
      expect(metric, `${id} 未出现在快照中`).toBeDefined();
      expect(metric.definition, `${id} 缺 definition`).toBeDefined();
      expect(metric.definition.code).toBe(id);
      expect(typeof metric.displayValue).toBe("string");
      // value 为 null 时 displayValue 必须是占位符，不能是 "0"
      if (metric.value === null) {
        expect(metric.displayValue).toBe(NO_DATA_TEXT);
      }
    }
  });

  it("报告章节都声明 referencedDefinitions，附录 A 非空", async () => {
    const { snapshot, query, dataset } = await makeSnapshot();
    const report = buildReport({
      snapshot,
      query,
      dataset,
      generatedAt: GENERATED_AT,
    });

    for (const section of report.sections) {
      expect(Array.isArray(section.referencedDefinitions)).toBe(true);
    }

    const appendix = report.sections.find(
      (s) => s.id === "metric_definitions_appendix",
    );
    expect(appendix).toBeDefined();
    if (appendix && appendix.id === "metric_definitions_appendix") {
      expect(appendix.payload.definitions.length).toBeGreaterThan(0);
    }
  });
});

describe("规范三：演示数据必须标注", () => {
  it("演示模式下快照与报告都标记为含演示数据", async () => {
    const { snapshot, query, dataset } = await makeSnapshot();

    expect(isDemoOrigin(snapshot.origin)).toBe(true);
    expect(snapshotHasDemoData(snapshot)).toBe(true);

    const report = buildReport({
      snapshot,
      query,
      dataset,
      generatedAt: GENERATED_AT,
    });
    expect(report.meta.containsDemoData).toBe(true);
  });

  it("Markdown 标题与受影响章节带 [演示数据] 标记", async () => {
    const { snapshot, query, dataset } = await makeSnapshot();
    const report = buildReport({
      snapshot,
      query,
      dataset,
      generatedAt: GENERATED_AT,
    });

    const markdown = renderReportMarkdown(report, {
      format: "markdown",
      externalAudience: true,
    });

    expect(markdown).toContain(DEMO_DATA_TAG);
    // 标题行必须带标记
    expect(markdown.split("\n")[0]).toContain(DEMO_DATA_TAG);
    // externalAudience 不得隐藏演示水印
    expect(markdown).toContain("不具备业务效力");
  });

  it("打印视图带水印且对外部字段做脱敏", async () => {
    const { snapshot, query, dataset } = await makeSnapshot();
    const report = buildReport({
      snapshot,
      query,
      dataset,
      generatedAt: GENERATED_AT,
    });

    const internal = renderReportPrintHtml(report, { format: "pdf" });
    const external = renderReportPrintHtml(report, {
      format: "pdf",
      externalAudience: true,
      includeProvenanceAppendix: true,
    });

    expect(internal).toContain(DEMO_DATA_TAG);
    expect(external).toContain(DEMO_DATA_TAG);
    // 对外版本隐藏生成人与溯源附录
    expect(internal).toContain("生成工具");
    expect(external).not.toContain("生成工具");
    expect(external).not.toContain("数据来源与清洗记录");
  });

  it("HTML 渲染对外部字段转义，防注入", async () => {
    const { snapshot, query, dataset } = await makeSnapshot();
    const report = buildReport({
      snapshot,
      query,
      dataset,
      generatedAt: GENERATED_AT,
    });

    const tainted = {
      ...report,
      meta: { ...report.meta, title: `<script>alert("x")</script>` },
    };
    const html = renderReportPrintHtml(tainted, { format: "print_html" });

    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });

  it("数据缺口以 null 呈现并写入局限说明，不当作 0", async () => {
    const { snapshot } = await makeSnapshot();
    const gaps = listNoDataMetrics(snapshot);

    for (const gap of gaps) {
      expect(snapshot.metrics[gap.metricId].value).toBeNull();
      expect(snapshot.metrics[gap.metricId].displayValue).toBe(NO_DATA_TEXT);
      expect(gap.reason.trim().length).toBeGreaterThan(0);
    }
  });
});
