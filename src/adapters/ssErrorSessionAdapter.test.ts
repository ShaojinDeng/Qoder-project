import { describe, expect, it } from "vitest";
import type {
  ISODate,
  McpRequest,
  SupplierQuery,
  UnknownRecord,
} from "@/types";
import {
  SsErrorSessionAdapter,
  SS_ERROR_SESSION_SOURCE,
  buildStrataPlans,
  pickSpreadPages,
  toErrorSessionInput,
} from "./ssErrorSessionAdapter";
import { sumEventWeights } from "@/utils/aggregate";

/**
 * ss_tool GetErrorSession 明细源单元测试。
 *
 * fixture 复刻 2026-11 实测响应形状（供应商 1908 / TravelokaV2）：
 * - 信封双层包裹：data.data.{total,data}，total 是该时间片的**权威事件总数**；
 * - 行是平铺明细，键名小写（sessionId / clientId / supplierAccountId）；
 * - `logTime` 不带时区偏移（如 `2026-11-20T02:36:51`），归一化时按东八区补齐；
 * - PageIndex 越界时 rows=[] 且 total=0（权威 total 只采信区间内的页）。
 *
 * 抽样加权是本源的核心口径：每层只取少量页，但用
 * 「层权威总数 / 层内取回行数」作为权重，使加权和恒等于权威总数，
 * 于是量级与趋势序列都是精确值而非抽样估计。
 */

const WINDOW = {
  start: "2026-11-20",
  end: "2026-11-20",
  granularity: "day",
  preset: "custom",
  timezone: "Asia/Shanghai",
} as const;

function makeQuery(
  supplierCode = "1908",
  window: SupplierQuery["window"] = WINDOW,
): SupplierQuery {
  return { supplierCode, window: { ...window }, compareMode: "none" };
}

function row(day: ISODate, index: number): UnknownRecord {
  return {
    sessionId: `s-${day}-${index}`,
    clientId: "HBG2C",
    supplierAccountId: 2562,
    supplierName: "TravelokaV2",
    // 实测明细的 logTime 不带偏移
    logTime: `${day}T02:36:51`,
    issueDescSupplier: "取消政策不一致 - RP_Search_Msg: success",
    issueDesc: "取消政策不一致 - RP_Search_Msg: success",
  };
}

function envelope(total: number, rows: UnknownRecord[]): UnknownRecord {
  return {
    httpStatusCode: 200,
    isSuccess: true,
    error: null,
    data: {
      message: "success",
      success: true,
      messageCode: 20000,
      data: { total, data: rows },
    },
  };
}

/**
 * 构造分页明细源：按 BeginTime 查该层权威总数，再按 PageIndex 切片；
 * 越界页复刻上游行为（rows=[]，total=0）。
 */
function pagedTransport(
  totalsByDay: Record<ISODate, number>,
  pageSize: number,
  capture?: McpRequest[],
): (request: McpRequest) => Promise<UnknownRecord> {
  return async (request) => {
    capture?.push(request);
    const day = String(request.params?.BeginTime ?? "").slice(0, 10) as ISODate;
    const total = totalsByDay[day] ?? 0;
    const pageIndex = Number(request.params?.PageIndex ?? 1);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    if (pageIndex < 1 || pageIndex > totalPages) return envelope(0, []);

    const start = (pageIndex - 1) * pageSize;
    const rows = Array.from(
      { length: Math.max(0, Math.min(pageSize, total - start)) },
      (_, i) => row(day, start + i),
    );
    return envelope(total, rows);
  };
}

describe("buildStrataPlans", () => {
  it("日粒度窗口一桶一层，各层首尾相接且不重叠", () => {
    const plans = buildStrataPlans({
      ...WINDOW,
      start: "2026-11-18",
      end: "2026-11-20",
    });

    expect(plans).toHaveLength(3);
    expect(plans.map((p) => [p.start, p.end])).toEqual([
      ["2026-11-18", "2026-11-18"],
      ["2026-11-19", "2026-11-19"],
      ["2026-11-20", "2026-11-20"],
    ]);
  });

  it("周粒度层的结束日为下一周起始前一天，末层落到窗口结束日", () => {
    const plans = buildStrataPlans({
      start: "2026-11-02",
      end: "2026-11-20",
      granularity: "week",
      preset: "custom",
      timezone: "Asia/Shanghai",
    });

    expect(plans.length).toBeGreaterThanOrEqual(2);
    expect(plans[0]).toMatchObject({ start: "2026-11-02", end: "2026-11-08" });
    expect(plans.at(-1)?.end).toBe("2026-11-20");
  });

  it("超过分层上限时把相邻桶合并为连续组（长窗口控制请求数）", () => {
    const plans = buildStrataPlans(
      { ...WINDOW, start: "2026-11-16", end: "2026-11-20" },
      2,
    );

    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({ start: "2026-11-16", end: "2026-11-18" });
    expect(plans[1]).toMatchObject({ start: "2026-11-19", end: "2026-11-20" });
  });

  it("非法窗口（start > end）返回空数组，由适配器报 invalid_payload", () => {
    expect(
      buildStrataPlans({ ...WINDOW, start: "2026-11-20", end: "2026-11-01" }),
    ).toEqual([]);
  });
});

describe("pickSpreadPages", () => {
  it("在 [1, totalPages] 内均匀取页，含首尾、升序、去重", () => {
    // 均匀取样按 Math.round(1 + i/(n-1) * (total-1))，取 3 页时为 1 / 5.5→6 / 10
    expect(pickSpreadPages(10, 3)).toEqual([1, 6, 10]);
    expect(pickSpreadPages(5, 2)).toEqual([1, 5]);
    expect(pickSpreadPages(1, 6)).toEqual([1]);
  });

  it("页数不少于总页数时返回全部页", () => {
    expect(pickSpreadPages(3, 6)).toEqual([1, 2, 3]);
  });

  it("非正入参返回空数组（不产生无意义请求）", () => {
    expect(pickSpreadPages(0, 3)).toEqual([]);
    expect(pickSpreadPages(5, 0)).toEqual([]);
    expect(pickSpreadPages(-1, -1)).toEqual([]);
  });
});

describe("toErrorSessionInput", () => {
  it("补齐合成字段：东八区时间、唯一 refNo、归属恒为 SUPPLIER、层权重", () => {
    const input = toErrorSessionInput(row("2026-11-20", 0), 3, 2.5);

    expect(input).not.toBeNull();
    expect(input?.ssLogTime).toBe("2026-11-20T02:36:51+08:00");
    expect(input?.ssEventRef).toBe("s-2026-11-20-0-E3");
    expect(input?.ssIssueSide).toBe("SUPPLIER");
    expect(input?.ssErrorCode).toBe("3004");
    expect(input?.ssStage).toBe("PRICE_VERIFY");
    expect(input?.ssEventWeight).toBe(2.5);
  });

  it("缺 sessionId 或时间的行返回 null，由调用方过滤", () => {
    expect(
      toErrorSessionInput({ ...row("2026-11-20", 0), sessionId: "" }, 0, 1),
    ).toBeNull();
    expect(
      toErrorSessionInput({ ...row("2026-11-20", 0), logTime: null }, 0, 1),
    ).toBeNull();
  });
});

describe("SsErrorSessionAdapter", () => {
  it("未配置 transport 时 probe=false，fetch 返回 adapter_unavailable", async () => {
    const adapter = new SsErrorSessionAdapter({});
    expect(await adapter.probe()).toBe(false);

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("adapter_unavailable");
  });

  it("演示编码（HTL-1001）返回 supplier_not_found 安全降级，不发请求", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SsErrorSessionAdapter({
      transport: pagedTransport({}, 50, capture),
    });

    const result = await adapter.fetch(makeQuery("HTL-1001"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("supplier_not_found");
    expect(capture).toHaveLength(0);
  });

  it("窗口内没有任何事件 → empty_result（业务空态，不是故障）", async () => {
    const adapter = new SsErrorSessionAdapter({
      transport: pagedTransport({ "2026-11-20": 0 }, 50),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("empty_result");
  });

  it("按 ss_tool 契约拼参：SupplierId（小写 d）+ 闭区间时分秒 + 分页", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SsErrorSessionAdapter({
      pageSize: 2,
      targetSampleRows: 4,
      maxPagesPerStratum: 2,
      transport: pagedTransport({ "2026-11-20": 10 }, 2, capture),
    });

    await adapter.fetch(makeQuery());

    const first = capture[0].params;
    expect(first?.SupplierId).toBe(1908);
    expect(first?.SupplierID).toBeUndefined();
    expect(first?.BeginTime).toBe("2026-11-20 00:00:00");
    expect(first?.EndTime).toBe("2026-11-20 23:59:59");
    expect(first?.PageIndex).toBe(1);
    expect(first?.PageSize).toBe(2);

    // 第二轮只补未取过的页：第 1 页不重复拉取
    expect(capture.map((r) => r.params?.PageIndex)).toEqual([1, 5]);
  });

  it("抽样加权后权重和恒等于权威总数（量级精确，不是抽样估计）", async () => {
    const adapter = new SsErrorSessionAdapter({
      pageSize: 2,
      targetSampleRows: 4,
      maxPagesPerStratum: 2,
      transport: pagedTransport({ "2026-11-20": 10 }, 2),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // 每层取 2 页 × 2 行 = 4 行，权重 10/4 = 2.5 ⇒ 加权和 = 10
    expect(result.value.records).toHaveLength(4);
    expect(result.value.records.every((r) => r.weight === 2.5)).toBe(true);
    expect(sumEventWeights(result.value.records)).toBeCloseTo(10, 6);
  });

  it("多层窗口：各层权重和相加 = 各层权威总数之和，趋势逐桶精确", async () => {
    const adapter = new SsErrorSessionAdapter({
      pageSize: 2,
      targetSampleRows: 6,
      maxPagesPerStratum: 1,
      transport: pagedTransport(
        { "2026-11-18": 12, "2026-11-19": 5, "2026-11-20": 30 },
        2,
      ),
    });

    const result = await adapter.fetch(
      makeQuery("1908", { ...WINDOW, start: "2026-11-18", end: "2026-11-20" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(sumEventWeights(result.value.records)).toBeCloseTo(47, 6);

    const weightByDay = new Map<ISODate, number>();
    for (const record of result.value.records) {
      weightByDay.set(
        record.occurredOn,
        (weightByDay.get(record.occurredOn) ?? 0) + (record.weight ?? 1),
      );
    }
    expect(weightByDay.get("2026-11-18")).toBeCloseTo(12, 6);
    expect(weightByDay.get("2026-11-19")).toBeCloseTo(5, 6);
    expect(weightByDay.get("2026-11-20")).toBeCloseTo(30, 6);
  });

  it("成功链路：维度归一化 + 真实 origin，源标识为 GetErrorSession", async () => {
    const adapter = new SsErrorSessionAdapter({
      endpoint: "https://gateway.internal/ss",
      transport: pagedTransport({ "2026-11-20": 3 }, 2),
    });

    expect(await adapter.probe()).toBe(true);
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.status).toBe("ok");
    expect(result.value.origin.provenance).toBe("real");
    expect(result.value.origin.source).toBe(SS_ERROR_SESSION_SOURCE);
    expect(result.value.records.every((r) => r.kind === "failure_event")).toBe(
      true,
    );

    const record = result.value.records[0];
    expect(record.dimensions.ownershipParty).toBe("supplier");
    expect(record.dimensions.stage).toBe("price_verify");
    expect(record.dimensions.errorCode).toBe("3004");
    expect(record.dimensions.sessionRef).toBe("s-2026-11-20-0");
    expect(record.dimensions.clientId).toBe("HBG2C");
    expect(record.occurredOn).toBe("2026-11-20");
    // 源无计数字段可映射：fields 保持空，计数一律走权重
    expect(record.fields.total).toBeUndefined();
  });

  it("extraFilters 透传（如 ClientID / SupplierAccountID 下钻）", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SsErrorSessionAdapter({
      transport: pagedTransport({ "2026-11-20": 2 }, 2, capture),
    });

    await adapter.fetch({
      ...makeQuery(),
      extraFilters: { ClientID: "HBG2C", SupplierAccountID: 2562 },
    });

    expect(capture[0].params?.ClientID).toBe("HBG2C");
    expect(capture[0].params?.SupplierAccountID).toBe(2562);
  });

  it("传输层超时 → timeout；鉴权失败 → auth_failed；业务失败 → invalid_payload", async () => {
    const timeoutResult = await new SsErrorSessionAdapter({
      transport: async () => {
        throw new Error("timeout after 20000ms");
      },
    }).fetch(makeQuery());
    expect(timeoutResult.ok).toBe(false);
    if (!timeoutResult.ok) expect(timeoutResult.error.code).toBe("timeout");

    const authResult = await new SsErrorSessionAdapter({
      transport: async () => {
        throw new Error("HTTP 401 Unauthorized");
      },
    }).fetch(makeQuery());
    expect(authResult.ok).toBe(false);
    if (!authResult.ok) expect(authResult.error.code).toBe("auth_failed");

    const businessResult = await new SsErrorSessionAdapter({
      transport: async () => ({
        httpStatusCode: 200,
        isSuccess: false,
        error: "参数异常",
        data: null,
      }),
    }).fetch(makeQuery());
    expect(businessResult.ok).toBe(false);
    if (!businessResult.ok) {
      expect(businessResult.error.code).toBe("invalid_payload");
    }
  });

  it("样本行全部落在窗口外 → degraded + schema_mismatch（显式降级，不静默）", async () => {
    const adapter = new SsErrorSessionAdapter({
      transport: async () =>
        envelope(2, [
          { ...row("2026-10-01", 0), logTime: "2026-10-01T10:00:00" },
          { ...row("2026-10-01", 1), logTime: "2026-10-01T11:00:00" },
        ]),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("degraded");
    expect(result.value.records).toHaveLength(0);
    expect(result.value.error?.code).toBe("schema_mismatch");
  });

  it("窗口无法切分时返回 invalid_payload", async () => {
    const adapter = new SsErrorSessionAdapter({
      transport: pagedTransport({ "2026-11-20": 3 }, 2),
    });

    const result = await adapter.fetch(
      makeQuery("1908", { ...WINDOW, start: "2026-11-20", end: "2026-11-01" }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_payload");
  });
});
