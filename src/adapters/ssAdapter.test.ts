import { describe, expect, it } from "vitest";
import type { McpRequest, SupplierQuery, UnknownRecord } from "@/types";
import {
  SsRateAccuracyAdapter,
  unwrapSsEnvelope,
  flattenRateAccuracyRows,
  normalizeSsTimestamp,
  deriveSsIssueSide,
  deriveSsErrorCode,
  buildUniqueRefNo,
  resolveSsSupplierId,
  toSsNormalizedInput,
} from "./ssAdapter";
import { SS_ISSUE_CODE_MAP } from "./fieldMappings";
import { detectConflicts } from "./normalize";

/**
 * ss_tool 真实适配器单元测试。
 *
 * fixture 复刻 2026-11 实测响应形状（供应商 1908 / TravelokaV2）：
 * - 统一信封双层包裹：data.data.{total,data}；total = L1 聚合组数；
 * - 聚合树深度可变：L1(酒店+房型+入离) → L2(账号+供应商房型) → L3(RatePlan，含 sessionId)
 *   → L4(叶子，totalCount:0)；也存在 L3 直接终止（dataList:null，totalCount:1）的形态；
 * - 同一 sessionId 同时出现在 L3 与其第一个 L4 子行（L3 是父行，不是独立事件）；
 * - logTime 带 +08:00，lastLogTime 不带偏移。
 */

const WINDOW = {
  start: "2026-11-20",
  end: "2026-11-20",
  granularity: "day",
  preset: "custom",
  timezone: "Asia/Shanghai",
} as const;

function makeQuery(supplierCode = "1908"): SupplierQuery {
  return { supplierCode, window: { ...WINDOW }, compareMode: "none" };
}

/** L4 叶子：totalCount:0、dataList:null */
function leaf4(overrides: UnknownRecord = {}): UnknownRecord {
  return {
    sessionId: "9aea45fb-9f92-4553-a67d-ff267b3df362",
    clientID: "HBG2C",
    supplierID: 1908,
    supplierName: null,
    supplierAccountID: 2562,
    supplierAccountName: null,
    supplierHotelID: "1000000114348",
    supplierRoomTypeID: "25310051",
    checkInDate: "2027-05-28T00:00:00",
    checkOutDate: "2027-05-29T00:00:00",
    logTime: "2026-11-20T02:36:51+08:00",
    issueDescSupplier:
      "取消政策不一致;价格列表不一致;总价不一致 - RP_Search_Msg: success",
    issueDataSupplier: true,
    issueDesc:
      "取消政策不一致;价格列表不一致;总价不一致 - RP_Search_Msg: success",
    issueData: false,
    totalCount: 0,
    issueDescGroup: null,
    dataList: null,
    ...overrides,
  };
}

/** L3 父行：携带 sessionId 且 dataList 非空（不是事件） */
function level3(
  children: UnknownRecord[],
  overrides: UnknownRecord = {},
): UnknownRecord {
  return {
    sessionId: "9aea45fb-9f92-4553-a67d-ff267b3df362",
    clientID: "HBG2C",
    supplierID: 1908,
    supplierName: "TravelokaV2",
    supplierAccountID: 2562,
    supplierAccountName: "Traveloka_B2C",
    supplierHotelID: "1000000114348",
    supplierRoomTypeID: "1012039043",
    checkInDate: "2027-05-28T00:00:00",
    checkOutDate: "2027-05-29T00:00:00",
    logTime: "2026-11-20T02:36:51+08:00",
    issueDescSupplier:
      "取消政策不一致;价格列表不一致;总价不一致 - RP_Search_Msg: success",
    issueDataSupplier: true,
    issueData: false,
    totalCount: children.length,
    issueDescGroup: [],
    dataList: children,
    ...overrides,
  };
}

/** L3 终止行：dataList:null + sessionId + totalCount:1（深度 3 的事件形态） */
function terminal3(
  sessionId: string,
  overrides: UnknownRecord = {},
): UnknownRecord {
  return leaf4({ sessionId, totalCount: 1, ...overrides });
}

/** L2 / L1 父行 */
function group(
  dataList: UnknownRecord[],
  overrides: UnknownRecord = {},
): UnknownRecord {
  const { dataList: _ignored, ...rest } = overrides;
  return {
    supplierID: 1908,
    supplierName: "TravelokaV2",
    supplierAccountID: 2562,
    checkInDate: "2027-05-28T00:00:00",
    checkOutDate: "2027-05-29T00:00:00",
    lastLogTime: "2026-11-20T02:36:52",
    totalCount: dataList.length,
    issueDescGroup: [],
    dataList,
    ...rest,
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

function transportOf(
  pages: UnknownRecord[],
  capture?: McpRequest[],
): (r: McpRequest) => Promise<UnknownRecord> {
  let call = 0;
  return async (request) => {
    capture?.push(request);
    const page = pages[Math.min(call, pages.length - 1)];
    call += 1;
    return page;
  };
}

/** 复刻实测树：L1(46) = L2a(39：L3 含 7 个 L4 叶子) + L2b(7 个深度 3 终止事件) */
function fixtureTree(): UnknownRecord[] {
  const l4 = Array.from({ length: 7 }, () => leaf4());
  const l3 = level3(l4);
  const l2a = group([l3]);
  const terminals = [
    terminal3("cc5d10ff-6bad-4af0-9064-b95f687ddcb4"),
    terminal3("e66e24d2-1111-2222-3333-444455556666"),
  ];
  const l2b = group(terminals);
  return [group([l2a, l2b])];
}

describe("unwrapSsEnvelope", () => {
  it("拆双层信封并取 data.data.{total,data}", () => {
    const result = unwrapSsEnvelope(envelope(601, fixtureTree()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.total).toBe(601);
    expect(result.value.rows).toHaveLength(1);
  });

  it("isSuccess:false 映射为 invalid_payload 而不是抛异常", () => {
    const result = unwrapSsEnvelope({
      httpStatusCode: 200,
      isSuccess: false,
      error: "参数异常",
      data: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_payload");
    expect(result.error.message).toContain("参数异常");
  });

  it("非对象响应映射为 invalid_payload", () => {
    expect(unwrapSsEnvelope(null).ok).toBe(false);
    expect(unwrapSsEnvelope([]).ok).toBe(false);
  });
});

describe("flattenRateAccuracyRows", () => {
  it("只收集 dataList 为空且携带 sessionId 的叶子行", () => {
    const leaves = flattenRateAccuracyRows(fixtureTree());
    // 7 个 L4 叶子 + 2 个深度 3 终止事件；L1/L2/L3 父行不计数
    expect(leaves).toHaveLength(9);
    expect(leaves.every((row) => row.dataList === null)).toBe(true);
    expect(leaves.every((row) => typeof row.sessionId === "string")).toBe(true);
  });

  it("父行携带 sessionId 也不算事件（同一 sessionId 不双计）", () => {
    const leaves = flattenRateAccuracyRows(fixtureTree());
    const parentSession = leaves.filter(
      (row) => row.sessionId === "9aea45fb-9f92-4553-a67d-ff267b3df362",
    );
    // 只有 7 个 L4 叶子；L3 父行同 sessionId 不出现
    expect(parentSession).toHaveLength(7);
  });

  it("不采信任何层级的 totalCount（深度 3 终止行 totalCount:1 同样按行计数）", () => {
    const leaves = flattenRateAccuracyRows(fixtureTree());
    const terminal = leaves.find(
      (row) => row.sessionId === "cc5d10ff-6bad-4af0-9064-b95f687ddcb4",
    );
    expect(terminal?.totalCount).toBe(1);
    expect(leaves).toHaveLength(9); // 事件数 = 叶子行数，与 totalCount 无关
  });

  it("超过防御深度上限的畸形树不会栈溢出", () => {
    let deep: UnknownRecord = leaf4({ sessionId: "deep-leaf" });
    for (let i = 0; i < 30; i += 1) {
      deep = { sessionId: `level-${i}`, dataList: [deep], totalCount: 1 };
    }
    expect(() => flattenRateAccuracyRows([deep])).not.toThrow();
  });
});

describe("normalizeSsTimestamp", () => {
  it("保留 logTime 已有的 +08:00 偏移", () => {
    expect(normalizeSsTimestamp("2026-11-20T02:36:51+08:00")).toBe(
      "2026-11-20T02:36:51+08:00",
    );
  });

  it("lastLogTime 不带偏移时按东八区补齐（不依赖运行主机时区）", () => {
    expect(normalizeSsTimestamp("2026-11-20T02:36:52")).toBe(
      "2026-11-20T02:36:52+08:00",
    );
  });

  it("无法解析的输入返回 undefined", () => {
    expect(normalizeSsTimestamp("not-a-date")).toBeUndefined();
    expect(normalizeSsTimestamp(null)).toBeUndefined();
  });
});

describe("deriveSsIssueSide", () => {
  it("issueDataSupplier:false → SUPPLIER", () => {
    expect(
      deriveSsIssueSide({ issueDataSupplier: false, issueData: false }),
    ).toBe("SUPPLIER");
  });

  it("仅渠道侧不准 → CHANNEL", () => {
    expect(
      deriveSsIssueSide({ issueDataSupplier: true, issueData: false }),
    ).toBe("CHANNEL");
  });

  it("两侧标记缺失 → PENDING（不硬归因）", () => {
    expect(deriveSsIssueSide({})).toBe("PENDING");
    expect(
      deriveSsIssueSide({ issueDataSupplier: true, issueData: true }),
    ).toBe("PENDING");
  });

  it("兼容 GetIssueReasonAnalysisAsync 的 issueSide 字段", () => {
    expect(deriveSsIssueSide({ issueSide: "Supplier" })).toBe("SUPPLIER");
    expect(deriveSsIssueSide({ issueSide: "Channel" })).toBe("CHANNEL");
  });
});

describe("deriveSsErrorCode", () => {
  it("实测文本（3007 位掩码）推导为 3007 且字典有中文名", () => {
    const code = deriveSsErrorCode(
      leaf4({
        issueDescSupplier:
          "取消政策不一致;价格列表不一致;总价不一致 - RP_Search_Msg: success",
      }),
    );
    expect(code).toBe("3007");
    expect(SS_ISSUE_CODE_MAP[code]).toBe("总价+价格列表+取消政策不一致");
  });

  it("决策链 first-match-wins：锁房优先于无房泛类", () => {
    expect(
      deriveSsErrorCode(
        leaf4({
          issueDescSupplier:
            "RatePlan 无房视为不准 - RatePlanLocked (- No available room.)",
        }),
      ),
    ).toBe("2006");
  });

  it("超时文本推导为 1003", () => {
    expect(
      deriveSsErrorCode(
        leaf4({
          issueDescSupplier:
            "RatePlan 无房视为不准 - SupplierException - RP_Search_Msg: 超时 - TaskCanceledException, Timeout 8000",
        }),
      ),
    ).toBe("1003");
  });

  it("无房细分：Hotel 有房 RP 无房 → 2001；渠道误判 → 2002；无细分 → 2003", () => {
    // deriveSsErrorCode 会合并 issueDescSupplier 与 issueDesc，两个字段都要覆盖
    const only = (text: string) =>
      leaf4({ issueDescSupplier: text, issueDesc: text });

    expect(
      deriveSsErrorCode(
        only("Hotel NoAvailableRoom，RatePlan 有房 - RP_Search_Msg: success"),
      ),
    ).toBe("2001");
    expect(
      deriveSsErrorCode(
        only("RatePlan 无房视为不准 - NoAvailableRoom，并且 Hotel 有房"),
      ),
    ).toBe("2002");
    expect(
      deriveSsErrorCode(
        only("RatePlan 无房视为不准 - NoAvailableRoom - 具体无房原因无细分"),
      ),
    ).toBe("2003");
  });

  it("无可识别关键词 → 4000 其他", () => {
    expect(
      deriveSsErrorCode(leaf4({ issueDescSupplier: "", issueDesc: "" })),
    ).toBe("4000");
  });
});

describe("resolveSsSupplierId / buildUniqueRefNo", () => {
  it("纯数字编码解析为 SupplierID，演示编码不误解析", () => {
    expect(resolveSsSupplierId("1908")).toBe(1908);
    expect(resolveSsSupplierId("HTL-1001")).toBeNull();
    expect(resolveSsSupplierId("HTL-1001", { "HTL-1001": 1908 })).toBe(1908);
  });

  it("refNo 追加行序号保证同 sessionId 多事件不被冲突折叠", () => {
    expect(buildUniqueRefNo("s-1", 0)).toBe("s-1-E0");
    expect(buildUniqueRefNo("s-1", 1)).toBe("s-1-E1");
  });
});

describe("toSsNormalizedInput", () => {
  it("写入合成字段供 SS_FIELD_MAPPINGS 映射", () => {
    const input = toSsNormalizedInput(leaf4(), 3);
    expect(input).not.toBeNull();
    expect(input?.ssLogTime).toBe("2026-11-20T02:36:51+08:00");
    expect(input?.ssEventRef).toBe("9aea45fb-9f92-4553-a67d-ff267b3df362-E3");
    expect(input?.ssIssueSide).toBe("CHANNEL");
    expect(input?.ssErrorCode).toBe("3007");
    expect(input?.ssStage).toBe("PRICE_VERIFY");
  });

  it("缺 sessionId 或时间的行返回 null（由调用方过滤）", () => {
    expect(
      toSsNormalizedInput({ ...leaf4(), sessionId: undefined }, 0),
    ).toBeNull();
    expect(
      toSsNormalizedInput({ ...leaf4(), logTime: null, lastLogTime: null }, 0),
    ).toBeNull();
  });
});

describe("SsRateAccuracyAdapter", () => {
  it("未配置 transport 时 probe=false，fetch 返回 adapter_unavailable", async () => {
    const adapter = new SsRateAccuracyAdapter({});
    expect(await adapter.probe()).toBe(false);

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("adapter_unavailable");
  });

  it("演示编码（HTL-1001）返回 supplier_not_found 安全降级", async () => {
    const adapter = new SsRateAccuracyAdapter({
      transport: transportOf([envelope(0, [])]),
    });
    const result = await adapter.fetch(makeQuery("HTL-1001"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("supplier_not_found");
  });

  it("成功链路：拍平 → 归一化 → 真实 origin，事件数 = 叶子行数", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SsRateAccuracyAdapter({
      endpoint: "https://gateway.internal/ss",
      transport: transportOf([envelope(1, fixtureTree())], capture),
    });

    expect(await adapter.probe()).toBe(true);
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.status).toBe("ok");
    expect(result.value.records).toHaveLength(9);
    expect(result.value.origin.provenance).toBe("real");
    expect(result.value.origin.source).toBe(
      "ss_tool/GetRateAccuracyStatisticsAsync",
    );
    expect(result.value.records.every((r) => r.kind === "failure_event")).toBe(
      true,
    );

    // 请求参数按 ss_tool 契约拼装
    const params = capture[0].params;
    expect(params?.SupplierID).toBe(1908);
    expect(params?.IssueType).toBe(0);
    expect(params?.BeginTime).toBe("2026-11-20 00:00:00");
    expect(params?.EndTime).toBe("2026-11-20 23:59:59");
    expect(params?.PageIndex).toBe(1);

    // 维度归一化：归属 / 阶段 / 错误码 / 会话
    const record = result.value.records[0];
    expect(record.dimensions.ownershipParty).toBe("platform"); // CHANNEL → platform
    expect(record.dimensions.stage).toBe("price_verify");
    expect(record.dimensions.errorCode).toBe("3007");
    expect(record.dimensions.sessionRef).toBe(
      "9aea45fb-9f92-4553-a67d-ff267b3df362",
    );
    // occurredOn 按 Asia/Shanghai 归一
    expect(record.occurredOn).toBe("2026-11-20");
    // 事件计数不采信 totalCount：fields 无 total
    expect(record.fields.total).toBeUndefined();
  });

  it("同 sessionId 多事件经 detectConflicts 后不折叠", async () => {
    const adapter = new SsRateAccuracyAdapter({
      transport: transportOf([envelope(1, fixtureTree())]),
    });
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { resolved, conflicts } = detectConflicts(result.value.records, [
      "ss_tool/GetRateAccuracyStatisticsAsync",
    ]);
    expect(resolved).toHaveLength(9);
    expect(conflicts).toHaveLength(0);
    expect(new Set(resolved.map((r) => r.refNo)).size).toBe(9);
  });

  it("分页：按 data.total 终止，不超过 maxPages", async () => {
    const page1 = envelope(3, [group([terminal3("s-page1")], { key: "g1" })]);
    const page2 = envelope(3, [group([terminal3("s-page2")], { key: "g2" })]);
    const page3 = envelope(3, [group([terminal3("s-page3")], { key: "g3" })]);
    const capture: McpRequest[] = [];
    const adapter = new SsRateAccuracyAdapter({
      pageSize: 1,
      maxPages: 5,
      transport: transportOf([page1, page2, page3], capture),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(capture).toHaveLength(3); // total=3，pageSize=1 → 3 页后停止
    expect(result.value.records).toHaveLength(3);
    expect(capture.map((r) => r.params?.PageIndex)).toEqual([1, 2, 3]);
  });

  it("maxPages 保护：页数达到上限即停止", async () => {
    const page = envelope(999, [group([terminal3("s-x")])]);
    const capture: McpRequest[] = [];
    const adapter = new SsRateAccuracyAdapter({
      pageSize: 1,
      maxPages: 2,
      transport: transportOf([page], capture),
    });

    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    expect(capture).toHaveLength(2);
  });

  it("窗口内无叶子事件 → empty_result（业务空态，不是故障）", async () => {
    const adapter = new SsRateAccuracyAdapter({
      transport: transportOf([envelope(1, [group([])])]),
    });
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("empty_result");
  });

  it("叶子日期全部落在窗口外 → 全量被清洗丢弃 → degraded + schema_mismatch 语义保持", async () => {
    // logTime 在窗口（2026-11-20）之外
    const outside = leaf4({ logTime: "2026-10-01T10:00:00+08:00" });
    const adapter = new SsRateAccuracyAdapter({
      transport: transportOf([envelope(1, [group([outside])])]),
    });
    const result = await adapter.fetch(makeQuery());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe("degraded");
    expect(result.value.records).toHaveLength(0);
    expect(result.value.error?.code).toBe("schema_mismatch");
  });

  it("传输层超时 → timeout；鉴权失败 → auth_failed", async () => {
    const timeoutAdapter = new SsRateAccuracyAdapter({
      transport: async () => {
        throw new Error("timeout after 20000ms");
      },
    });
    const timeoutResult = await timeoutAdapter.fetch(makeQuery());
    expect(timeoutResult.ok).toBe(false);
    if (!timeoutResult.ok) expect(timeoutResult.error.code).toBe("timeout");

    const authAdapter = new SsRateAccuracyAdapter({
      transport: async () => {
        throw new Error("HTTP 401 Unauthorized");
      },
    });
    const authResult = await authAdapter.fetch(makeQuery());
    expect(authResult.ok).toBe(false);
    if (!authResult.ok) expect(authResult.error.code).toBe("auth_failed");
  });

  it("extraFilters 透传（如 ClientID / SupplierAccountID 下钻）", async () => {
    const capture: McpRequest[] = [];
    const adapter = new SsRateAccuracyAdapter({
      transport: transportOf([envelope(1, fixtureTree())], capture),
    });
    const query: SupplierQuery = {
      ...makeQuery(),
      extraFilters: { ClientID: "HBG2C", SupplierAccountID: 2562 },
    };
    await adapter.fetch(query);
    expect(capture[0].params?.ClientID).toBe("HBG2C");
    expect(capture[0].params?.SupplierAccountID).toBe(2562);
  });
});
