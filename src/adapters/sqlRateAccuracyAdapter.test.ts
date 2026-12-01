import { describe, expect, it } from "vitest";
import type { McpRequest, SupplierQuery, UnknownRecord } from "@/types";
import {
  SqlRateAccuracyAdapter,
  SQL_RATE_ACCURACY_SOURCE,
  SQL_TEMPLATE_OVERVIEW,
  SQL_TEMPLATE_HOURLY,
  buildShardRanges,
  parseRateAccuracyRows,
} from "./sqlRateAccuracyAdapter";
import { sumEventWeights } from "@/utils/aggregate";

const WINDOW_DAY = {
  start: "2026-11-23",
  end: "2026-11-24",
  granularity: "day",
  preset: "custom",
  timezone: "Asia/Shanghai",
} as const;

function makeQuery(
  supplierCode = "1589",
  window: SupplierQuery["window"] = { ...WINDOW_DAY },
): SupplierQuery {
  return { supplierCode, window: { ...window }, compareMode: "none" };
}

function buildMarkdown(
  headers: string[],
  rows: string[][],
  declaredCount?: number,
): string {
  const headerLine = `| ${headers.join(" | ")} |`;
  const separator = `| ${headers.map(() => "---").join(" | ")} |`;
  const dataLines = rows.map((row) => `| ${row.join(" | ")} |`);
  const parts = [headerLine, separator, ...dataLines];
  if (declaredCount !== undefined) {
    parts.push("", `共 ${declaredCount} 条记录`);
  }
  return parts.join("\n");
}

const OVERVIEW_HEADERS = [
  "SupplierID",
  "总请求数",
  "准确数",
  "问题数",
  "准确率%",
];

const HOURLY_HEADERS = [
  "时间段",
  "总请求数",
  "准确数",
  "问题数",
  "准确率%",
];

function fakeTransport(handlers: {
  overview: (request: McpRequest) => string;
  hourly: (request: McpRequest) => string;
  capture?: McpRequest[];
}): (request: McpRequest) => Promise<UnknownRecord> {
  return async (request: McpRequest) => {
    handlers.capture?.push(request);
    const templateId = Number(request.params?.template_id);
    const text =
      templateId === SQL_TEMPLATE_HOURLY
        ? handlers.hourly(request)
        : handlers.overview(request);
    return { text };
  };
}

describe("parseRateAccuracyRows", () => {
  it("概览模板：表头自洽（总 = 准 + 问）且行计数正确", () => {
    const text = buildMarkdown(
      OVERVIEW_HEADERS,
      [["1589", "446", "367", "79", "82.29"]],
      1,
    );
    const result = parseRateAccuracyRows({ text }, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    const row = result.value[0];
    expect(row.total).toBe(446);
    expect(row.accurate).toBe(367);
    expect(row.problem).toBe(79);
    expect(row.bucketAt).toBeNull();
    expect(row.total).toBe((row.accurate ?? 0) + (row.problem ?? 0));
  });

  it("趋势模板：带 bucketAt 且补 +08:00 时区偏移", () => {
    const text = buildMarkdown(
      HOURLY_HEADERS,
      [
        ["2026-11-23 10:00:00", "100", "80", "20", "80.00"],
        ["2026-11-23 11:00:00", "150", "120", "30", "80.00"],
      ],
      2,
    );
    const result = parseRateAccuracyRows({ text }, true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0].bucketAt).toBe("2026-11-23T10:00:00+08:00");
    expect(result.value[1].bucketAt).toBe("2026-11-23T11:00:00+08:00");
  });

  it("非表格文本返回 invalid_payload", () => {
    const result = parseRateAccuracyRows({ text: "权限不足，请联系管理员" }, false);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_payload");
  });
});

describe("buildShardRanges", () => {
  it("窗口 <= maxShardDays 时只产生一个分片", () => {
    const shards = buildShardRanges({
      start: "2026-11-23",
      end: "2026-11-29",
    });
    expect(shards).toHaveLength(1);
    expect(shards[0]).toEqual({
      start: "2026-11-23",
      end: "2026-11-29",
    });
  });

  it("窗口 > maxShardDays 时切成多个首尾相接的分片", () => {
    const shards = buildShardRanges({
      start: "2026-11-23",
      end: "2026-12-10",
    });
    expect(shards.length).toBeGreaterThanOrEqual(2);
    expect(shards[0].start).toBe("2026-11-23");
    expect(shards[0].end).toBe("2026-11-29");
    expect(shards.at(-1)?.end).toBe("2026-12-10");
  });

  it("空窗口（start > end）返回空数组", () => {
    expect(
      buildShardRanges({ start: "2026-11-29", end: "2026-11-23" }),
    ).toEqual([]);
  });
});

describe("SqlRateAccuracyAdapter", () => {
  it("未配置 transport 时 probe=false，fetch 返回 adapter_unavailable", async () => {
    const adapter = new SqlRateAccuracyAdapter({});
    expect(await adapter.probe()).toBe(false);
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("adapter_unavailable");
  });

  it("非数字供应商码 -> supplier_not_found，不发请求", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () => buildMarkdown(OVERVIEW_HEADERS, [["1589", "446", "367", "79", "82.29"]]),
        hourly: () => buildMarkdown(HOURLY_HEADERS, []),
        capture,
      }),
    });
    const result = await adapter.fetch(makeQuery("HTL-1001"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("supplier_not_found");
    expect(capture).toHaveLength(0);
  });

  it("概览模板总请求数为 0 -> empty_result", async () => {
    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "0", "0", "0", "0"]]),
        hourly: () => buildMarkdown(HOURLY_HEADERS, []),
      }),
    });
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("empty_result");
  });

  it("列顺序打乱仍可正确解析（按名字取列，不依赖下标）", async () => {
    const shuffledOverview = ["准确率%", "问题数", "准确数", "总请求数", "SupplierID"];
    const shuffledHourly = ["时间段", "准确率%", "问题数", "准确数", "总请求数"];

    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () =>
          buildMarkdown(shuffledOverview, [["82.29", "79", "367", "446", "1589"]]),
        hourly: () =>
          buildMarkdown(shuffledHourly, [
            ["2026-11-23 10:00:00", "80.00", "40", "160", "200"],
            ["2026-11-24 10:00:00", "84.15", "39", "207", "246"],
          ]),
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("ok");
    expect(result.value.records.length).toBeGreaterThan(0);
    expect(sumEventWeights(result.value.records)).toBeCloseTo(446, 6);
  });

  it("成功链路：2 记录加权分解 Sigma weight = 总量，记录 kind 为 search_request", async () => {
    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "400", "300", "100", "75.00"]]),
        // Single shard covers both days; return both rows in one response
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [
            ["2026-11-23 10:00:00", "200", "150", "50", "75.00"],
            ["2026-11-24 10:00:00", "200", "150", "50", "75.00"],
          ]),
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.status).toBe("ok");
    expect(result.value.origin.provenance).toBe("real");
    expect(result.value.origin.source).toBe(SQL_RATE_ACCURACY_SOURCE);

    const records = result.value.records;
    expect(records.every((r) => r.kind === "search_request")).toBe(true);
    expect(records).toHaveLength(4);
    expect(sumEventWeights(records)).toBeCloseTo(400, 6);

    const weightByDay = new Map<string, number>();
    for (const record of records) {
      weightByDay.set(
        record.occurredOn,
        (weightByDay.get(record.occurredOn) ?? 0) + (record.weight ?? 1),
      );
    }
    expect(weightByDay.get("2026-11-23")).toBeCloseTo(200, 6);
    expect(weightByDay.get("2026-11-24")).toBeCloseTo(200, 6);

    const accurateRecords = records.filter((r) => r.dimensions.accurate === "Y");
    const problemRecords = records.filter((r) => r.dimensions.accurate === "N");
    expect(accurateRecords).toHaveLength(2);
    expect(problemRecords).toHaveLength(2);
    expect(sumEventWeights(accurateRecords)).toBeCloseTo(300, 6);
    expect(sumEventWeights(problemRecords)).toBeCloseTo(100, 6);
  });

  it("交叉校验不一致 -> degraded（分片汇总 !== 概览总数）", async () => {
    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "400", "300", "100", "75.00"]]),
        // Only return 350 total (150 + 200), not 400
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [
            ["2026-11-23 10:00:00", "150", "100", "50", "66.67"],
            ["2026-11-24 10:00:00", "200", "150", "50", "75.00"],
          ]),
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.status).toBe("degraded");
    expect(result.value.error).toBeDefined();
    expect(result.value.error?.code).toBe("invalid_payload");
    expect(result.value.error?.message).toContain("不一致");
    expect(result.value.error?.message).toContain("350");
    expect(result.value.error?.message).toContain("400");
  });

  it("传输层超时 -> timeout；鉴权失败 -> auth_failed", async () => {
    const timeoutResult = await new SqlRateAccuracyAdapter({
      transport: async () => {
        throw new Error("timeout after 20000ms");
      },
    }).fetch(makeQuery());
    expect(timeoutResult.ok).toBe(false);
    if (!timeoutResult.ok) expect(timeoutResult.error.code).toBe("timeout");

    const authResult = await new SqlRateAccuracyAdapter({
      transport: async () => {
        throw new Error("HTTP 401 Unauthorized");
      },
    }).fetch(makeQuery());
    expect(authResult.ok).toBe(false);
    if (!authResult.ok) expect(authResult.error.code).toBe("auth_failed");
  });

  it("按模板分别传参：template_id + supplierId + beginTime + endTime", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: fakeTransport({
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "100", "80", "20", "80.00"]]),
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [["2026-11-23 10:00:00", "100", "80", "20", "80.00"]]),
        capture,
      }),
    });

    await adapter.fetch(makeQuery());

    expect(capture.length).toBeGreaterThanOrEqual(2);

    const overviewCall = capture.find(
      (r) => r.params?.template_id === SQL_TEMPLATE_OVERVIEW,
    );
    expect(overviewCall).toBeDefined();
    expect(overviewCall?.params?.params).toMatchObject({
      supplierId: 1589,
      beginTime: "2026-11-23 00:00:00",
      endTime: "2026-11-24 23:59:59",
    });

    const hourlyCalls = capture.filter(
      (r) => r.params?.template_id === SQL_TEMPLATE_HOURLY,
    );
    expect(hourlyCalls.length).toBeGreaterThanOrEqual(1);
  });
});
