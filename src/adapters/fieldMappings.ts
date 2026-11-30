import type { FieldMapping } from "@/types";

/**
 * 字段映射注册表（口径对齐的配置化入口）。
 *
 * 每个数据源的"字段名 / 日期格式 / 单位 / 枚举值"差异都登记在这里，
 * 归一化器（normalize.ts）只读配置、不写死任何源字段名。
 *
 * 接线新数据源的标准动作：
 * 1. 在 `McpSourceId` 里登记 sourceId；
 * 2. 在此追加 FieldMapping；
 * 3. 实现 SupplierDataAdapter 并注册到 registry。
 */

/** 归一化后的通用维度键，聚合层只认这些名字 */
const DIM = {
  hasAvailability: "hasAvailability",
  accurate: "accurate",
  matched: "matched",
  success: "success",
  stage: "stage",
  errorCode: "errorCode",
  errorLabel: "errorLabel",
  ownershipParty: "ownershipParty",
  hotelId: "hotelId",
  sessionRef: "sessionRef",
  clientId: "clientId",
  supplierAccountId: "supplierAccountId",
} as const;

/** 布尔型标记归一化：各源的 Y/N、true/false、1/0 统一为 Y/N */
const FLAG_ENUM = { Y: "Y", N: "N", true: "Y", false: "N", "1": "Y", "0": "N" };

/** 链路阶段归一化：各源阶段编码统一为内部三阶段 */
const STAGE_ENUM = {
  SEARCH: "search",
  PRICE_VERIFY: "price_verify",
  VERIFY: "price_verify",
  ORDER: "order",
  BOOKING: "order",
};

/** 归属方归一化：统一为 supplier / platform / pending */
const PARTY_ENUM = {
  SUPPLIER: "supplier",
  VENDOR: "supplier",
  PLATFORM: "platform",
  SELF: "platform",
  CHANNEL: "platform",
  PENDING: "pending",
  UNKNOWN: "pending",
};

/** Qwen MCP 源字段映射（snake_case） */
export const QWEN_FIELD_MAPPINGS: FieldMapping[] = [
  {
    sourceId: "qwen_hotel_search",
    kind: "search_request",
    dateField: "request_time",
    dateFormat: "YYYY-MM-DD HH:mm:ss",
    refNoField: "session_id",
    fields: {
      request_cnt: "total",
      available_cnt: "passed",
      unavailable_cnt: "failed",
      nights: "quantity",
      response_ms: "ms",
    },
    dimensions: {
      avail_flag: DIM.hasAvailability,
      price_accurate_flag: DIM.accurate,
      hotel_id: DIM.hotelId,
      session_id: DIM.sessionRef,
    },
    enumMappings: {
      avail_flag: FLAG_ENUM,
      price_accurate_flag: FLAG_ENUM,
    },
  },
  {
    sourceId: "qwen_hotel_order",
    kind: "price_verify",
    dateField: "verify_time",
    dateFormat: "epoch_ms",
    refNoField: "session_id",
    fields: {
      verify_cnt: "total",
      pass_cnt: "passed",
      reject_cnt: "failed",
      verify_ms: "ms",
    },
    dimensions: {
      match_flag: DIM.matched,
      hotel_id: DIM.hotelId,
      session_id: DIM.sessionRef,
    },
    enumMappings: { match_flag: FLAG_ENUM },
  },
  {
    sourceId: "qwen_hotel_order",
    kind: "order_request",
    dateField: "order_create_time",
    dateFormat: "epoch_ms",
    refNoField: "order_no",
    fields: {
      order_cnt: "total",
      confirmed_cnt: "passed",
      rejected_cnt: "failed",
      nights: "quantity",
      order_ms: "ms",
    },
    dimensions: {
      success_flag: DIM.success,
      hotel_id: DIM.hotelId,
      session_id: DIM.sessionRef,
    },
    enumMappings: { success_flag: FLAG_ENUM },
  },
];

/** 后端分销域 API 的字段映射（REST，camelCase，单位与 MCP 源不同） */
export const BACKEND_FIELD_MAPPINGS: FieldMapping[] = [
  {
    sourceId: "backend_distribution_api",
    kind: "search_request",
    dateField: "requestedAt",
    dateFormat: "YYYY-MM-DD",
    refNoField: "sessionId",
    fields: {
      requestCount: "total",
      availableCount: "passed",
      unavailableCount: "failed",
      nightCount: "quantity",
      responseSeconds: "ms",
    },
    // 后端耗时以秒上报，统一换算为毫秒
    unitConversions: { responseSeconds: 1000 },
    dimensions: {
      hasRooms: DIM.hasAvailability,
      priceAccurate: DIM.accurate,
      hotelCode: DIM.hotelId,
      sessionId: DIM.sessionRef,
    },
    enumMappings: { hasRooms: FLAG_ENUM, priceAccurate: FLAG_ENUM },
  },
  {
    sourceId: "backend_distribution_api",
    kind: "price_verify",
    dateField: "verifiedAt",
    dateFormat: "epoch_s",
    refNoField: "sessionId",
    fields: {
      verifyCount: "total",
      passCount: "passed",
      rejectCount: "failed",
    },
    dimensions: {
      matched: DIM.matched,
      hotelCode: DIM.hotelId,
      sessionId: DIM.sessionRef,
    },
    enumMappings: { matched: FLAG_ENUM },
  },
  {
    sourceId: "backend_distribution_api",
    kind: "order_request",
    dateField: "createdAt",
    dateFormat: "epoch_s",
    refNoField: "orderNumber",
    fields: {
      orderCount: "total",
      confirmedCount: "passed",
      failedCount: "failed",
      nightCount: "quantity",
    },
    dimensions: {
      succeeded: DIM.success,
      hotelCode: DIM.hotelId,
      sessionId: DIM.sessionRef,
    },
    enumMappings: { succeeded: FLAG_ENUM },
  },
  {
    sourceId: "backend_distribution_api",
    kind: "failure_event",
    dateField: "occurredAt",
    dateFormat: "YYYY-MM-DD",
    refNoField: "eventId",
    fields: {
      eventCount: "total",
      affectedSessions: "quantity",
      resolutionMinutes: "hours",
    },
    // 处置时长以分钟上报，统一换算为小时
    unitConversions: { resolutionMinutes: 1 / 60 },
    dimensions: {
      stage: DIM.stage,
      reasonCode: DIM.errorCode,
      reasonName: DIM.errorLabel,
      ownerParty: DIM.ownershipParty,
      sessionId: DIM.sessionRef,
    },
    enumMappings: {
      stage: STAGE_ENUM,
      ownerParty: PARTY_ENUM,
    },
  },
];

/**
 * ss_tool 真实源（GetRateAccuracyStatisticsAsync）的字段映射。
 *
 * 源特点（2026-11 实测）：
 * 1. 返回"酒店+房型+入离日期"聚合树，深度可变（3 或 4 层），叶子行才是一次不准事件；
 *    叶子判定 = `dataList` 为 null/空 且携带 `sessionId`（ssAdapter.flattenRateAccuracyRows）；
 * 2. 树上各层的 `totalCount` 是聚合计数，向下求和会重复计数，**一律不采信**；
 *    事件数 = 叶子行数（inaccuracy_event_count 按记录数统计，fields 留空）；
 * 3. 叶子行只有 `issueDescSupplier` / `issueDesc` 文本，没有 IssueID；
 *    错误编码由 ssAdapter.deriveSsErrorCode 按字典关键词推导（决策链：锁房→超时→无房→价格/取消/餐型位掩码→其他）；
 * 4. 归属方由 `issueDataSupplier` / `issueData` 布尔推导为合成字段 `ssIssueSide`
 *    （SUPPLIER / CHANNEL / PENDING），再经 PARTY_ENUM 归一化；
 * 5. `logTime` 带 +08:00 偏移，`lastLogTime` 不带；ssAdapter 统一补偏移后写入合成字段 `ssLogTime`；
 * 6. 同一 sessionId 可对应多条事件，refNo 用合成字段 `ssEventRef`（sessionId + 行序号）保证唯一，
 *    避免 detectConflicts 按 kind:refNo 折叠；原始 sessionId 保留在 sessionRef 维度。
 */
export const SS_FIELD_MAPPINGS: FieldMapping[] = [
  {
    sourceId: "ss_rate_accuracy",
    kind: "failure_event",
    dateField: "ssLogTime",
    dateFormat: "YYYY-MM-DD HH:mm:ss",
    refNoField: "ssEventRef",
    // 事件数 = 叶子行数；源 totalCount 是聚合值，禁止映射为计数字段
    fields: {},
    dimensions: {
      ssIssueSide: DIM.ownershipParty,
      ssErrorCode: DIM.errorCode,
      ssErrorLabel: DIM.errorLabel,
      ssStage: DIM.stage,
      supplierHotelID: DIM.hotelId,
      sessionId: DIM.sessionRef,
      clientID: DIM.clientId,
      supplierAccountID: DIM.supplierAccountId,
    },
    enumMappings: {
      ssIssueSide: PARTY_ENUM,
      ssStage: STAGE_ENUM,
    },
  },
];

/**
 * ss_tool 真实源（GetErrorSession，平铺明细）的字段映射。
 *
 * 与上面的聚合树源相比有三点差异：
 * 1. 行是**平铺明细**而非树，一条行 = 一次验价不准事件，无需判叶子；
 * 2. 行内键名用小写 d（`clientId` / `supplierAccountId`），与树源的大写 D 不同；
 * 3. 数据量远超可拉取上限，适配层做分层抽样并写入合成字段 `ssEventWeight`，
 *    归一化器据此填 `NormalizedRecord.weight`；聚合层按权重求和，
 *    因此量级与趋势序列是精确值，错误分类占比是时间均匀覆盖下的无偏估计。
 *
 * 归属方（`ssIssueSide`）由适配器恒写为 SUPPLIER：实测抽样 90 个 session 的
 * issueSide 全部为 Supplier，且 `IssueData` 入参不构成供应商侧/渠道侧的互斥划分。
 * 该口径局限已写入 metricDefinitions 的 caveats，并在报告中显式声明。
 */
export const SS_ERROR_SESSION_FIELD_MAPPINGS: FieldMapping[] = [
  {
    sourceId: "ss_error_session",
    kind: "failure_event",
    dateField: "ssLogTime",
    dateFormat: "YYYY-MM-DD HH:mm:ss",
    refNoField: "ssEventRef",
    // 事件数按记录权重求和；源无计数字段可映射，fields 留空
    fields: {},
    weightField: "ssEventWeight",
    dimensions: {
      ssIssueSide: DIM.ownershipParty,
      ssErrorCode: DIM.errorCode,
      ssErrorLabel: DIM.errorLabel,
      ssStage: DIM.stage,
      sessionId: DIM.sessionRef,
      clientId: DIM.clientId,
      supplierAccountId: DIM.supplierAccountId,
    },
    enumMappings: {
      ssIssueSide: PARTY_ENUM,
      ssStage: STAGE_ENUM,
    },
  },
];

/**
 * sql_query 真实源（SelectDB rateaccuracy，template_rate_accuracy）的字段映射。
 *
 * 源特点（2026-11 实测）：
 * 1. 网关返回 **Markdown 表格文本**而非 JSON，适配器先经 markdownTable 解析成行对象，
 *    再写入下列合成字段（`sql*` 前缀，避免与源列名耦合）；
 * 2. 一行源数据是**聚合计数**（总请求数 / 准确数 / 问题数），不是逐条明细。
 *    为了让既有的"按权重求和"聚合口径直接复用，适配器把每个时间桶拆成
 *    两条记录：准确（weight=准确数，accurate=Y）与不准（weight=问题数，accurate=N）。
 *    于是 Σweight = 总请求数，加权占比 = 准确率%，与源侧 `准确率%` 可交叉校验；
 * 3. `log_time` 已是 Asia/Shanghai 墙上时间（实测 max(log_time) ≈ NOW()，
 *    与 UTC_TIMESTAMP() 差 8 小时），适配器补 `+08:00` 偏移后写入 `sqlBucketAt`，
 *    使归属日不随运行主机时区漂移；
 * 4. 不写 refNo：本源是聚合桶而非单据，且 detectConflicts 按 `kind:refNo` 折叠，
 *    给聚合记录编造 refNo 会让不同桶互相吞掉。
 */
export const SQL_RATE_ACCURACY_FIELD_MAPPINGS: FieldMapping[] = [
  {
    sourceId: "sql_rate_accuracy",
    kind: "search_request",
    dateField: "sqlBucketAt",
    dateFormat: "YYYY-MM-DD HH:mm:ss",
    // 计数走权重：一条记录代表 weight 次真实事件
    fields: {},
    weightField: "sqlEventWeight",
    dimensions: {
      sqlAccurate: DIM.accurate,
      sqlClientId: DIM.clientId,
    },
    enumMappings: {
      sqlAccurate: FLAG_ENUM,
    },
  },
];

/**
 * GetRateAccuracyStatisticsAsync 的 IssueType 入参编码 → 内部链路阶段。
 * 注意：与 GetClientRateAccuracyStatisticsAsync 的 IssueType（0=供应商侧/1=渠道侧）不是同一套编码。
 * 该源的全部不准事件都发生在验价（反查）环节，因此统一归入 price_verify。
 */
export const SS_ISSUE_TYPE_STAGE_MAP: Record<number, "price_verify"> = {
  // 0=全部, 10=超时, 20=无房, 30=价格变化, 40=其他
  0: "price_verify",
  10: "price_verify",
  20: "price_verify",
  30: "price_verify",
  40: "price_verify",
};

/**
 * ss_tool 不准原因编码字典（源自 am_channel_issue_dict，2026-11 快照）。
 * key = IssueID（3001~3015 为位掩码：总价1 | 价格列表2 | 取消政策4 | 餐型8，编码 = 3000 + 掩码）。
 */
export const SS_ISSUE_CODE_MAP: Record<string, string> = {
  "1001": "反查超时(视为准确)",
  "1002": "反查异常(视为准确)",
  "1003": "供应商验价超时/异常",
  "2001": "RP有房反查无房",
  "2002": "渠道误判无房·反查有房",
  "2003": "双方真无房·供应商库存",
  "2004": "内部停售关房",
  "2005": "供应商限流假无房",
  "2006": "RP 被锁",
  "3001": "总价不一致",
  "3002": "价格列表不一致",
  "3003": "总价+价格列表不一致",
  "3004": "取消政策不一致",
  "3005": "总价+取消政策不一致",
  "3006": "价格列表+取消政策不一致",
  "3007": "总价+价格列表+取消政策不一致",
  "3008": "餐型不一致",
  "3009": "总价+餐型不一致",
  "3010": "价格列表+餐型不一致",
  "3011": "总价+价格列表+餐型不一致",
  "3012": "取消政策+餐型不一致",
  "3013": "总价+取消政策+餐型不一致",
  "3014": "价格列表+取消政策+餐型不一致",
  "3015": "四项全不一致",
  "4000": "其他/未细分",
  "4001": "验价未知错误",
  "4002": "Agoda CSV 修正盖章",
  "4003": "Agoda 壳子修正标记",
};

/** 全部映射（含演示源），按 sourceId + kind 查找 */
export const ALL_FIELD_MAPPINGS: FieldMapping[] = [
  ...QWEN_FIELD_MAPPINGS,
  ...BACKEND_FIELD_MAPPINGS,
  ...SS_FIELD_MAPPINGS,
  ...SS_ERROR_SESSION_FIELD_MAPPINGS,
  ...SQL_RATE_ACCURACY_FIELD_MAPPINGS,
];

/** 查找映射；找不到返回 null，由调用方报 schema_mismatch */
export function findFieldMapping(
  sourceId: FieldMapping["sourceId"],
  kind: FieldMapping["kind"],
): FieldMapping | null {
  return (
    ALL_FIELD_MAPPINGS.find(
      (m) => m.sourceId === sourceId && m.kind === kind,
    ) ?? null
  );
}
