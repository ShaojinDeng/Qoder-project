import type {
  AdapterError,
  McpToolDescriptor,
  Result,
  SourceFetchResult,
  SupplierDataAdapter,
  SupplierQuery,
  UnknownRecord,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { callMcpTool, MCP_NOT_WIRED } from "./mcpClient";
import { normalizeRecords } from "./normalize";
import { createRealOrigin } from "./demo";
import { SS_FIELD_MAPPINGS, SS_ISSUE_CODE_MAP } from "./fieldMappings";

/**
 * ss_tool 真实适配器（第 1 个公司内部 MCP 源）。
 *
 * 对接工具：`GetRateAccuracyStatisticsAsync`（酒店 Hotel 级别验价准确率统计）。
 *
 * 源能力边界（2026-11 实测，写入口径 caveats）：
 * - 只提供"验价不准事件"明细：可支撑 inaccuracy_event_count 与归属占比
 *   （supplier_side_fail_share / pending_investigation_share）；
 * - 不提供查价/验价/下单的请求分母，也不提供任何耗时字段：
 *   准确率绝对值、转化率、P95 一律保持 no_data 安全降级（null，不用 0 兜底），
 *   由 sql_query 模板 4（准确率概览）在第二阶段补分母；
 * - 响应为"酒店+房型+入离日期"聚合树，深度可变（3 或 4 层）。
 *   叶子行（dataList 为 null 且携带 sessionId）才是一次事件；
 *   树上各层 totalCount 是聚合计数，向下求和会重复计数，一律不采信。
 *
 * 分层约束（SPEC.md §6）：本文件只做取数、清洗与口径对齐，不做任何聚合计算；
 * 网络调用只经由 mcpClient.callMcpTool；业务态一律返回 Result，不抛异常。
 */

/** 源标识：与 PRIMARY_SOURCES / createRealOrigin 保持一致 */
export const SS_RATE_ACCURACY_SOURCE = "ss_tool/GetRateAccuracyStatisticsAsync";

/** ss_tool 服务端时间默认按东八区解释（lastLogTime 不带偏移量） */
export const SS_DEFAULT_UTC_OFFSET = "+08:00";

/** 聚合树最大递归深度（实测 3~4 层，留出防御余量） */
const MAX_TREE_DEPTH = 8;

export const SS_RATE_ACCURACY_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "ss_rate_accuracy",
  server: "ss_tool",
  tool: "GetRateAccuracyStatisticsAsync",
  description:
    "验价不准事件明细（酒店级聚合树拍平为叶子事件），提供不准事件数与归属方结构；无请求分母与耗时字段",
  domains: ["quality", "service"],
  providesMetrics: [
    "inaccuracy_event_count",
    "supplier_side_fail_share",
    "pending_investigation_share",
  ],
  // 该源只产出失败/不准事件明细，没有查价、验价、下单的请求分母
  producesKinds: ["failure_event"],
  schemaVersion: METRIC_SCHEMA_VERSION,
  available: false,
};

export interface SsAdapterOptions {
  /** ss_tool MCP 网关地址（来自 VITE_MCP_SS_ENDPOINT） */
  endpoint?: string;
  timeoutMs?: number;
  retries?: number;
  /** 每页 L1 聚合组数，源上限 200 */
  pageSize?: number;
  /** 分页保护上限，防止窗口过大时无限拉取 */
  maxPages?: number;
  /** 供应商编码 → ss_tool 数字 SupplierID 的显式映射（优先于纯数字解析） */
  supplierIdByCode?: Record<string, number>;
  /** 接线后由后端会话下发；前端不持久化密钥 */
  transport?: (
    request: Parameters<typeof callMcpTool>[0],
  ) => Promise<UnknownRecord | UnknownRecord[] | null>;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 信封内页数据 */
export interface SsEnvelopePage {
  /** L1 聚合组总数（分页终止条件，不是事件数） */
  total: number;
  /** 当前页 L1 聚合组 */
  rows: UnknownRecord[];
}

/**
 * 拆统一信封：`{httpStatusCode, isSuccess, error, data:{message, success, data:{total, data:[…]}}}`。
 * 业务失败（isSuccess/success 为 false）返回 invalid_payload，不抛异常。
 */
export function unwrapSsEnvelope(
  raw: UnknownRecord | UnknownRecord[] | null,
  source: string = SS_RATE_ACCURACY_SOURCE,
): Result<SsEnvelopePage> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: `${source} 响应不是对象信封`,
        source,
      },
    };
  }

  if (raw.isSuccess === false) {
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: `${source} 业务失败：${typeof raw.error === "string" ? raw.error : "未知错误"}`,
        source,
      },
    };
  }

  const inner = raw.data;
  if (isRecord(inner) && inner.success === false) {
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: `${source} 业务失败：${typeof inner.message === "string" ? inner.message : "未知错误"}`,
        source,
      },
    };
  }

  const page = isRecord(inner) ? inner.data : undefined;
  const rows = isRecord(page) && Array.isArray(page.data) ? page.data : [];
  const rawTotal = isRecord(page) ? page.total : undefined;
  const total =
    typeof rawTotal === "number" && Number.isFinite(rawTotal)
      ? rawTotal
      : rows.length;

  return {
    ok: true,
    value: {
      total,
      rows: rows.filter((row): row is UnknownRecord => isRecord(row)),
    },
  };
}

function readSessionId(row: UnknownRecord): string | undefined {
  // 实测为小写 `sessionId`；兼容文档口径的 `sessionID`
  for (const key of ["sessionId", "sessionID"] as const) {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * 把深度可变（3 或 4 层）的聚合树拍平为叶子事件行。
 *
 * 计数规则（已对官方 totalCount 逐层核验）：
 * - 只收集 `dataList` 为 null/空 **且** 携带 sessionId 的行；
 * - 父行（dataList 非空）永远不计数，即使父行自身携带 sessionId
 *   （同一 sessionId 会同时出现在 L3 与其第一个 L4 子行，父行不是独立事件）；
 * - 深度 3 的终止行（totalCount:1）与深度 4 的叶子（totalCount:0）都是事件；
 * - 任何层级的 totalCount 都不求和、不采信。
 */
export function flattenRateAccuracyRows(
  rows: UnknownRecord[],
): UnknownRecord[] {
  const leaves: UnknownRecord[] = [];

  const visit = (row: UnknownRecord, depth: number): void => {
    if (depth > MAX_TREE_DEPTH) return;

    const children = row.dataList;
    const hasChildren = Array.isArray(children) && children.length > 0;

    if (!hasChildren) {
      if (readSessionId(row)) leaves.push(row);
      return;
    }

    for (const child of children as unknown[]) {
      if (isRecord(child)) visit(child, depth + 1);
    }
  };

  for (const row of rows) visit(row, 0);
  return leaves;
}

/**
 * 时间戳归一：`logTime` 带 +08:00 偏移、`lastLogTime` 不带。
 * 不带偏移的按东八区解释（服务端本地时间），补显式偏移后交给 normalizeDate，
 * 避免 `new Date("2026-11-20T02:36:52")` 被按运行主机时区解析。
 */
export function normalizeSsTimestamp(
  value: unknown,
  defaultOffset: string = SS_DEFAULT_UTC_OFFSET,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value
    .trim()
    .match(
      /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/,
    );
  if (!match) return undefined;
  const [, date, time, offset] = match;
  return `${date}T${time}${offset ?? defaultOffset}`;
}

/**
 * 归属方推导：issueDataSupplier / issueData 表示"供应商侧 / 渠道侧是否准确"。
 * - 供应商侧不准（issueDataSupplier === false）→ SUPPLIER；
 * - 否则渠道侧不准（issueData === false）→ CHANNEL（归一化为 platform，即我方侧）；
 * - 两侧标记都缺失或都"准确"却仍有不准描述 → PENDING（待排查，不硬归因）。
 * 兼容 GetIssueReasonAnalysisAsync 的 issueSide（Supplier / Channel）字段。
 */
export function deriveSsIssueSide(
  row: UnknownRecord,
): "SUPPLIER" | "CHANNEL" | "PENDING" {
  const issueSide = row.issueSide;
  if (typeof issueSide === "string") {
    if (/supplier/i.test(issueSide)) return "SUPPLIER";
    if (/channel/i.test(issueSide)) return "CHANNEL";
  }

  if (row.issueDataSupplier === false) return "SUPPLIER";
  if (row.issueData === false) return "CHANNEL";
  return "PENDING";
}

/** 价格类不一致位掩码：总价 1 | 价格列表 2 | 取消政策 4 | 餐型 8，编码 = 3000 + 掩码 */
const PRICE_MASK_KEYWORDS: [RegExp, number][] = [
  [/总价不一致/, 1],
  [/价格列表不一致/, 2],
  [/取消政策不一致/, 4],
  [/餐型不一致/, 8],
];

/**
 * 从不准原因文本推导错误编码（叶子行没有 IssueID，只有描述文本）。
 * 决策链与 GetIssueReasonAnalysisAsync 保持同序（first-match-wins）：
 * 锁房 → 超时/异常 → 价格类位掩码 → 无房细分 → 未知错误 → 其他。
 * 编码字典见 fieldMappings.SS_ISSUE_CODE_MAP（源自 am_channel_issue_dict）。
 */
export function deriveSsErrorCode(row: UnknownRecord): string {
  const text = [row.issueDescSupplier, row.issueDesc]
    .filter((v): v is string => typeof v === "string")
    .join(" ; ");

  if (/RatePlanLocked|锁房|锁单/i.test(text)) return "2006";

  if (/超时|Timeout|TaskCanceledException|SupplierException/i.test(text)) {
    return "1003";
  }

  let mask = 0;
  for (const [pattern, bit] of PRICE_MASK_KEYWORDS) {
    if (pattern.test(text)) mask |= bit;
  }
  if (mask > 0) return String(3000 + mask);

  if (/停售|StopSell/i.test(text)) return "2004";
  if (/限流|LimitedCall/i.test(text)) return "2005";

  if (/NoAvailableRoom|无房/i.test(text)) {
    if (/具体无房原因无细分/.test(text)) return "2003";
    if (/并且\s*Hotel\s*有房/.test(text)) return "2002";
    if (/Hotel\s*NoAvailableRoom/.test(text) && /RatePlan\s*有房/.test(text)) {
      return "2001";
    }
    return "2003";
  }

  if (/UnexpectedError|未知错误/i.test(text)) return "4001";
  if (/Agoda/i.test(text) && /修正/.test(text)) return "4002";

  return "4000";
}

/** 错误分类标签：优先取字典中文名，其次原始描述文本 */
export function deriveSsErrorLabel(row: UnknownRecord, code: string): string {
  const dictLabel = SS_ISSUE_CODE_MAP[code];
  if (dictLabel) return dictLabel;

  const text = [row.issueDescSupplier, row.issueDesc]
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => (v as string).trim());
  return text[0] ?? "未分类不准原因";
}

/**
 * 事件唯一单据号：同一 sessionId 可对应多条叶子事件，
 * 直接用 sessionId 会被 detectConflicts 按 kind:refNo 折叠。
 * 与演示数据的 `${sessionRef}-E${sequence}` 先例保持一致。
 */
export function buildUniqueRefNo(sessionId: string, index: number): string {
  return `${sessionId}-E${index}`;
}

/**
 * 供应商编码 → ss_tool 数字 SupplierID。
 * 只接受显式映射或"整串纯数字"的编码；`HTL-1001` 这类演示编码
 * 不得被误解析为真实供应商 ID（返回 null → supplier_not_found）。
 */
export function resolveSsSupplierId(
  supplierCode: string,
  supplierIdByCode?: Record<string, number>,
): number | null {
  const explicit = supplierIdByCode?.[supplierCode];
  if (typeof explicit === "number" && Number.isFinite(explicit)) {
    return explicit;
  }

  const trimmed = supplierCode.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * 叶子行 → 归一化输入行：把推导出的合成字段（ss 前缀）写回行内，
 * 由 SS_FIELD_MAPPINGS 统一映射到维度键，本函数不做任何计数/聚合。
 */
export function toSsNormalizedInput(
  leaf: UnknownRecord,
  index: number,
): UnknownRecord | null {
  const sessionId = readSessionId(leaf);
  if (!sessionId) return null;

  const occurredAt =
    normalizeSsTimestamp(leaf.logTime) ??
    normalizeSsTimestamp(leaf.lastLogTime);
  if (!occurredAt) return null;

  const code = deriveSsErrorCode(leaf);

  return {
    ...leaf,
    ssLogTime: occurredAt,
    ssEventRef: buildUniqueRefNo(sessionId, index),
    ssIssueSide: deriveSsIssueSide(leaf),
    ssErrorCode: code,
    ssErrorLabel: deriveSsErrorLabel(leaf, code),
    // 该源全部事件发生在验价（反查）环节
    ssStage: "PRICE_VERIFY",
  };
}

/** ss_tool 验价准确率适配器 */
export class SsRateAccuracyAdapter implements SupplierDataAdapter {
  readonly descriptor: McpToolDescriptor = SS_RATE_ACCURACY_DESCRIPTOR;

  constructor(private readonly options: SsAdapterOptions = {}) {}

  async probe(): Promise<boolean> {
    return Boolean(this.options.transport);
  }

  async fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>> {
    const source = SS_RATE_ACCURACY_SOURCE;

    if (!this.options.transport) {
      return {
        ok: false,
        error: {
          code: "adapter_unavailable",
          message: `${MCP_NOT_WIRED}: ${source} 尚未接线，已请求降级`,
          source,
        },
      };
    }

    const supplierId = resolveSsSupplierId(
      query.supplierCode,
      this.options.supplierIdByCode,
    );
    if (supplierId === null) {
      const error: AdapterError = {
        code: "supplier_not_found",
        message: `${source} 无法把供应商编码 "${query.supplierCode}" 解析为 ss_tool SupplierID（需纯数字编码或显式映射）`,
        source,
      };
      return { ok: false, error };
    }

    const mapping =
      SS_FIELD_MAPPINGS.find(
        (m) => m.sourceId === "ss_rate_accuracy" && m.kind === "failure_event",
      ) ?? null;
    if (!mapping) {
      const error: AdapterError = {
        code: "schema_mismatch",
        message: `${source} 缺少字段映射，无法完成口径对齐`,
        source,
      };
      return { ok: false, error };
    }

    try {
      const pageSize = this.options.pageSize ?? 200;
      const maxPages = this.options.maxPages ?? 5;

      const leaves: UnknownRecord[] = [];
      let firstPayload: Awaited<ReturnType<typeof callMcpTool>> | null = null;
      let fetchedGroups = 0;
      let total = Number.POSITIVE_INFINITY;

      for (let pageIndex = 1; pageIndex <= maxPages; pageIndex += 1) {
        const payload = await callMcpTool(
          {
            tool: this.descriptor,
            query,
            timeoutMs: this.options.timeoutMs ?? 20000,
            retries: this.options.retries ?? 1,
            params: {
              ...(query.extraFilters ?? {}),
              SupplierID: supplierId,
              // 0=全部（10 超时 / 20 无房 / 30 价格变化 / 40 其他）
              IssueType: 0,
              BeginTime: `${query.window.start} 00:00:00`,
              EndTime: `${query.window.end} 23:59:59`,
              PageIndex: pageIndex,
              PageSize: pageSize,
            },
          },
          {
            endpoint: this.options.endpoint,
            transport: this.options.transport,
          },
        );

        firstPayload ??= payload;

        const envelope = unwrapSsEnvelope(payload.raw, source);
        if (!envelope.ok) return envelope;

        const { rows, total: pageTotal } = envelope.value;
        total = pageTotal;
        fetchedGroups += rows.length;
        leaves.push(...flattenRateAccuracyRows(rows));

        if (rows.length === 0 || rows.length < pageSize) break;
        if (fetchedGroups >= total) break;
      }

      if (!firstPayload) {
        const error: AdapterError = {
          code: "invalid_payload",
          message: `${source} 未发起任何有效请求（maxPages 配置异常）`,
          source,
        };
        return { ok: false, error };
      }

      const inputs = leaves
        .map((leaf, index) => toSsNormalizedInput(leaf, index))
        .filter((row): row is UnknownRecord => row !== null);

      if (inputs.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内没有验价不准事件记录`,
          source,
        };
        return { ok: false, error };
      }

      const origin = createRealOrigin(source, firstPayload.receivedAt);

      const normalized = normalizeRecords(inputs, {
        mapping,
        supplierCode: query.supplierCode,
        timezone: query.window.timezone ?? "Asia/Shanghai",
        origin,
        windowStart: query.window.start,
        windowEnd: query.window.end,
      });

      const allRejected =
        normalized.stats.accepted === 0 && normalized.stats.received > 0;

      const result: SourceFetchResult = {
        tool: { ...this.descriptor, available: true },
        status: allRejected ? "degraded" : "ok",
        records: normalized.records,
        payload: firstPayload,
        stats: normalized.stats,
        origin,
        ...(allRejected
          ? {
              error: {
                code: "schema_mismatch",
                message: `${source} 全部记录被清洗丢弃：${normalized.rejections[0]?.reason ?? "未知原因"}`,
                source,
              } satisfies AdapterError,
            }
          : {}),
      };

      return { ok: true, value: result };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const code: AdapterError["code"] = /timeout/i.test(message)
        ? "timeout"
        : /401|403|auth/i.test(message)
          ? "auth_failed"
          : "network_error";

      return {
        ok: false,
        error: { code, message, source, cause },
      };
    }
  }
}
