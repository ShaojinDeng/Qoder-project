import { describe, expect, it } from "vitest";
import type { McpRequest, SupplierQuery, UnknownRecord } from "@/types";
import {
  SqlRateAccuracyAdapter,
  SQL_RATE_ACCURACY_SOURCE,
  SQL_BARE_TOOL,
  SQL_TEMPLATE_OVERVIEW,
  SQL_TEMPLATE_HOURLY,
  buildShardRanges,
  buildDailyAggregateSql,
  parseDailyAggregateRows,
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
      preferBareSql: false,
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
      preferBareSql: false,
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
      preferBareSql: false,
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
      preferBareSql: false,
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
      preferBareSql: false,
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
      preferBareSql: false,
      transport: async () => {
        throw new Error("timeout after 20000ms");
      },
    }).fetch(makeQuery());
    expect(timeoutResult.ok).toBe(false);
    if (!timeoutResult.ok) expect(timeoutResult.error.code).toBe("timeout");

    const authResult = await new SqlRateAccuracyAdapter({
      preferBareSql: false,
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
      preferBareSql: false,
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

/** 裸 SQL 日聚合的表头（源实测列名） */
const DAILY_HEADERS = ["stat_date", "total_cnt", "accurate_cnt", "problem_cnt"];

/**
 * 按 tool 名分发的假传输层。
 *
 * 裸 SQL 与模板走同一个 server 的两个 tool，只靠 template_id 无法区分
 * （裸 SQL 请求里没有 template_id），因此这里按 `tool.tool` 分发。
 */
function bareTransport(handlers: {
  bare?: (request: McpRequest) => string;
  overview?: (request: McpRequest) => string;
  hourly?: (request: McpRequest) => string;
  capture?: McpRequest[];
}): (request: McpRequest) => Promise<UnknownRecord> {
  return async (request: McpRequest) => {
    handlers.capture?.push(request);

    if (request.tool.tool === SQL_BARE_TOOL) {
      if (!handlers.bare) throw new Error("未预期地调用了裸 SQL");
      return { text: handlers.bare(request) };
    }

    const templateId = Number(request.params?.template_id);
    if (templateId === SQL_TEMPLATE_HOURLY) {
      if (!handlers.hourly) throw new Error("未预期地调用了趋势模板");
      return { text: handlers.hourly(request) };
    }
    if (!handlers.overview) throw new Error("未预期地调用了概览模板");
    return { text: handlers.overview(request) };
  };
}

describe("buildDailyAggregateSql", () => {
  it("生成按日聚合语句：GROUP BY 日期 + issue_id = 0 判定准确", () => {
    const sql = buildDailyAggregateSql(1589, "2026-11-23", "2026-11-24");
    expect(sql).not.toBeNull();
    expect(sql).toContain("rate_accuracy_supplier");
    expect(sql).toContain("supplier_id = 1589");
    expect(sql).toContain("log_time >= '2026-11-23 00:00:00'");
    expect(sql).toContain("log_time <= '2026-11-24 23:59:59'");
    expect(sql).toContain("GROUP BY DATE_FORMAT(log_time, '%Y-%m-%d')");
    expect(sql).toContain("issue_id = 0");
  });

  it("非法供应商 ID 或非 YYYY-MM-DD 日期返回 null（不把未校验输入拼进 SQL）", () => {
    expect(buildDailyAggregateSql(0, "2026-11-23", "2026-11-24")).toBeNull();
    expect(buildDailyAggregateSql(-1, "2026-11-23", "2026-11-24")).toBeNull();
    expect(buildDailyAggregateSql(1.5, "2026-11-23", "2026-11-24")).toBeNull();
    expect(buildDailyAggregateSql(1589, "2026-11-23", "2026/11/24")).toBeNull();
    expect(
      buildDailyAggregateSql(1589, "2026-11-23' OR 1=1 --", "2026-11-24"),
    ).toBeNull();
  });
});

describe("parseDailyAggregateRows", () => {
  it("解析日聚合表：按名字取列并补齐日期语义", () => {
    const parsed = parseDailyAggregateRows({
      text: buildMarkdown(
        DAILY_HEADERS,
        [
          ["2026-11-23", "222", "180", "42"],
          ["2026-11-24", "224", "187", "37"],
        ],
        2,
      ),
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.hasDateColumn).toBe(true);
    expect(parsed.value.declaredRowCount).toBe(2);
    expect(parsed.value.rows).toEqual([
      { date: "2026-11-23", total: 222, accurate: 180, problem: 42 },
      { date: "2026-11-24", total: 224, accurate: 187, problem: 37 },
    ]);
  });

  it("有日期列的零行 -> hasDateColumn=true（窗口内确实没数据）", () => {
    const parsed = parseDailyAggregateRows({
      text: buildMarkdown(DAILY_HEADERS, []),
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.rows).toHaveLength(0);
    expect(parsed.value.hasDateColumn).toBe(true);
  });

  it("列名漂移的零行 -> hasDateColumn=false（契约漂移，需回退模板）", () => {
    const parsed = parseDailyAggregateRows({
      text: buildMarkdown(["the_date", "cnt"], []),
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.hasDateColumn).toBe(false);
  });

  it("非表格文本 -> invalid_payload（不用空数组冒充无数据）", () => {
    const parsed = parseDailyAggregateRows({ text: "❌ 查询失败：连接超时" });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.code).toBe("invalid_payload");
  });

  it("日期列不可解析的行被丢弃，不猜归属日", () => {
    const parsed = parseDailyAggregateRows({
      text: buildMarkdown(DAILY_HEADERS, [
        ["不是日期", "10", "8", "2"],
        ["2026-11-24", "20", "16", "4"],
      ]),
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.rows).toHaveLength(1);
    expect(parsed.value.rows[0].date).toBe("2026-11-24");
  });
});

describe("SqlRateAccuracyAdapter 裸 SQL 主路径", () => {
  it("成功链路：一次 SQL 取回整窗口，Σweight = 总请求数", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: bareTransport({
        bare: () =>
          buildMarkdown(
            DAILY_HEADERS,
            [
              ["2026-11-23", "222", "180", "42"],
              ["2026-11-24", "224", "187", "37"],
            ],
            2,
          ),
        capture,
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
    expect(sumEventWeights(records)).toBeCloseTo(446, 6);

    const accurate = records.filter((r) => r.dimensions.accurate === "Y");
    const problem = records.filter((r) => r.dimensions.accurate === "N");
    expect(sumEventWeights(accurate)).toBeCloseTo(367, 6);
    expect(sumEventWeights(problem)).toBeCloseTo(79, 6);

    // 只发一次裸 SQL，模板路径完全没被触碰（这是它比模板省 5 次调用的原因）
    expect(capture).toHaveLength(1);
    expect(capture[0].tool.tool).toBe(SQL_BARE_TOOL);
    expect(capture[0].params?.chart).toBe("none");
    expect(String(capture[0].params?.sql)).toContain("supplier_id = 1589");
  });

  it("窗口内零行 -> empty_result，不再回退模板重查同一张表", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: bareTransport({
        bare: () => buildMarkdown(DAILY_HEADERS, [], 0),
        overview: () => buildMarkdown(OVERVIEW_HEADERS, []),
        capture,
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("empty_result");
    expect(capture).toHaveLength(1);
    expect(capture[0].tool.tool).toBe(SQL_BARE_TOOL);
  });

  it("裸 SQL 超时 -> 自动回退模板路径并取到数据", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: bareTransport({
        bare: () => {
          throw new Error("timeout after 25000ms");
        },
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "400", "300", "100", "75.00"]]),
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [
            ["2026-11-23 10:00:00", "200", "150", "50", "75.00"],
            ["2026-11-24 10:00:00", "200", "150", "50", "75.00"],
          ]),
        capture,
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("ok");
    expect(sumEventWeights(result.value.records)).toBeCloseTo(400, 6);

    // 裸 SQL 试过且失败，随后模板概览 + 趋势补齐
    expect(capture.some((r) => r.tool.tool === SQL_BARE_TOOL)).toBe(true);
    expect(
      capture.some((r) => r.params?.template_id === SQL_TEMPLATE_OVERVIEW),
    ).toBe(true);
  });

  it("列名漂移（无日期列的零行）-> 回退模板路径而非误报无流量", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      transport: bareTransport({
        // 源改了列名：返回一张结构完全不同的空表
        bare: () => buildMarkdown(["log_date", "cnt"], []),
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "100", "80", "20", "80.00"]]),
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [
            ["2026-11-23 10:00:00", "50", "40", "10", "80.00"],
            ["2026-11-24 10:00:00", "50", "40", "10", "80.00"],
          ]),
        capture,
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(sumEventWeights(result.value.records)).toBeCloseTo(100, 6);
    expect(
      capture.some((r) => r.params?.template_id === SQL_TEMPLATE_OVERVIEW),
    ).toBe(true);
  });

  it("窗口超过 maxBareWindowDays 时按日分片并发，结果累加到同一批日桶", async () => {
    const capture: McpRequest[] = [];
    // 5 天窗口 + 上限 2 天 => 3 个分片（2/2/1）
    const adapter = new SqlRateAccuracyAdapter({
      maxBareWindowDays: 2,
      transport: bareTransport({
        bare: (request) => {
          const sql = String(request.params?.sql ?? "");
          const start = /log_time >= '(\d{4}-\d{2}-\d{2})/.exec(sql)?.[1];
          if (!start) throw new Error(`分片 SQL 缺少起始日期: ${sql}`);
          // 每片回一行，日计数固定 10/8/2，便于核对累加
          return buildMarkdown(DAILY_HEADERS, [[start, "10", "8", "2"]], 1);
        },
        capture,
      }),
    });

    const result = await adapter.fetch(
      makeQuery("1589", {
        start: "2026-11-20",
        end: "2026-11-24",
        granularity: "day",
        preset: "custom",
        timezone: "Asia/Shanghai",
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(capture).toHaveLength(3);
    // 每片只覆盖自己那几天的行，累加后总权重 = 出现过的日桶数 × 10
    const weight = sumEventWeights(result.value.records);
    expect(weight).toBeCloseTo(30, 6);
    expect(result.value.status).toBe("ok");
  });

  it("源声明行数多于实际解析行数 -> degraded 并保留已取回数据", async () => {
    const adapter = new SqlRateAccuracyAdapter({
      transport: bareTransport({
        bare: () =>
          buildMarkdown(
            DAILY_HEADERS,
            [
              ["2026-11-23", "222", "180", "42"],
              ["2026-11-24", "224", "187", "37"],
            ],
            // 源声称有 9 行，实际只回了 2 行 => 疑似截断
            9,
          ),
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("degraded");
    expect(result.value.error?.code).toBe("invalid_payload");
    expect(result.value.error?.message).toContain("截断");
    expect(sumEventWeights(result.value.records)).toBeCloseTo(446, 6);
  });

  it("preferBareSql=false 时完全不发裸 SQL（源侧改表结构的应急开关）", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SqlRateAccuracyAdapter({
      preferBareSql: false,
      transport: bareTransport({
        bare: () => buildMarkdown(DAILY_HEADERS, [["2026-11-23", "10", "8", "2"]]),
        overview: () =>
          buildMarkdown(OVERVIEW_HEADERS, [["1589", "100", "80", "20", "80.00"]]),
        hourly: () =>
          buildMarkdown(HOURLY_HEADERS, [
            ["2026-11-23 10:00:00", "50", "40", "10", "80.00"],
            ["2026-11-24 10:00:00", "50", "40", "10", "80.00"],
          ]),
        capture,
      }),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(capture.every((r) => r.tool.tool !== SQL_BARE_TOOL)).toBe(true);
  });
});
