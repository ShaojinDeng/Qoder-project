import type {
  McpToolDescriptor,
  Result,
  SupplierProfile,
  UnknownRecord,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { callMcpTool, MCP_NOT_WIRED, type McpTransport } from "./mcpClient";
import { createRealOrigin } from "./demo";
import { resolveSsSupplierId, type SsAdapterOptions } from "./ssAdapter";

/**
 * ss_tool 供应商主档查询（GetSupplierDocument）。
 *
 * 定位：这是**主数据查询**，不是指标源。它不产出 NormalizedRecord，
 * 因此不参与 DOMAIN_SOURCE_ORDER 路由，也不进 AdaptedDataset.sources，
 * 只负责把用户输入的数字 ID（如 `1908`）解析成真实供应商名称，
 * 供报告标题与看板抬头使用。
 *
 * 为什么必须有它：真实模式下如果拿不到主档，就只能回落到演示主档，
 * 而演示主档会**凭空生成** tier / buyer / category 等业务字段，
 * 那是把演示数据混进真实报告（违反 SPEC.md 的演示数据隔离要求）。
 * 因此这里的降级策略是：拿不到真实名称就用编码占位，绝不编造属性。
 *
 * 实测口径（2026-11）：
 * - 入参键为小写 `id`；
 * - 名称位于 `data.data.data.interfaceBasicInfo.name`；
 * - 未知 id 返回字符串 `"null"`（而非 JSON null），必须显式拦截；
 * - 信封的 isSuccess / success 可能是布尔，也可能是字符串 `"true"`。
 *
 * 分层约束（SPEC.md §6）：网络调用只经由 mcpClient.callMcpTool；
 * 业务态一律返回 Result，不抛异常。
 */

/** 源标识：与 createRealOrigin 保持一致，写入 SupplierProfile.origin */
export const SS_SUPPLIER_DOCUMENT_SOURCE = "ss_tool/GetSupplierDocument";

export const SS_SUPPLIER_DOCUMENT_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "ss_supplier_document",
  server: "ss_tool",
  tool: "GetSupplierDocument",
  description:
    "供应商主档查询（名称等主数据）；不产出指标记录，仅用于报告抬头与编码解析",
  domains: [],
  providesMetrics: [],
  // 主档查询不产出任何指标记录
  producesKinds: [],
  schemaVersion: METRIC_SCHEMA_VERSION,
  available: false,
};

export interface FetchSsSupplierProfileOptions extends SsAdapterOptions {
  /** 自定义传输层；缺省视为未接线，返回 adapter_unavailable */
  transport?: McpTransport;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 判断信封是否声明业务失败。
 * 兼容三种写法：布尔 false、字符串 "false"、字符串 "0"。
 */
function isFailureFlag(value: unknown): boolean {
  if (value === false) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "false" || normalized === "0";
}

/**
 * 读取可能位于多层 `data` 嵌套下的业务对象。
 * 实测形状为 `{isSuccess, data:{message, success, data:{interfaceBasicInfo:{…}}}}`，
 * 这里逐层下钻而不写死层数，以便上游包装层数变化时仍能工作。
 */
function digPayload(raw: UnknownRecord): Result<UnknownRecord> {
  if (isFailureFlag(raw.isSuccess)) {
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: `${SS_SUPPLIER_DOCUMENT_SOURCE} 业务失败：${typeof raw.error === "string" ? raw.error : "未知错误"}`,
        source: SS_SUPPLIER_DOCUMENT_SOURCE,
      },
    };
  }

  let node: unknown = raw.data;
  let guard = 0;

  // 最多下钻 4 层，防御异常嵌套导致死循环
  while (guard < 4) {
    if (!isRecord(node)) break;
    if (isFailureFlag(node.success)) {
      return {
        ok: false,
        error: {
          code: "invalid_payload",
          message: `${SS_SUPPLIER_DOCUMENT_SOURCE} 业务失败：${typeof node.message === "string" ? node.message : "未知错误"}`,
          source: SS_SUPPLIER_DOCUMENT_SOURCE,
        },
      };
    }
    // 命中业务对象即停止；否则继续往里走一层
    if (isRecord(node.interfaceBasicInfo) || typeof node.name === "string") {
      return { ok: true, value: node };
    }
    node = node.data;
    guard += 1;
  }

  return isRecord(node)
    ? { ok: true, value: node }
    : {
        ok: false,
        error: {
          code: "invalid_payload",
          message: `${SS_SUPPLIER_DOCUMENT_SOURCE} 响应缺少主档数据体`,
          source: SS_SUPPLIER_DOCUMENT_SOURCE,
        },
      };
}

/**
 * 从主档对象里取名称。
 * 未知 id 会返回字符串 `"null"` / `"undefined"`，必须当作"没有名称"处理，
 * 否则报告标题会出现"null"这种脏数据。
 */
export function readSsSupplierName(payload: UnknownRecord): string | null {
  const candidates: unknown[] = [
    isRecord(payload.interfaceBasicInfo)
      ? payload.interfaceBasicInfo.name
      : undefined,
    payload.name,
    payload.supplierName,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed === "" || trimmed === "null" || trimmed === "undefined") {
      continue;
    }
    return trimmed;
  }

  return null;
}

/** 名称解析不出来时的占位档案：只用编码，不编造 tier / buyer 等属性 */
function fallbackProfile(supplierCode: string): SupplierProfile {
  return {
    code: supplierCode,
    name: supplierCode,
    origin: createRealOrigin(
      SS_SUPPLIER_DOCUMENT_SOURCE,
      new Date().toISOString(),
    ),
  };
}

/**
 * 查询真实供应商主档。
 *
 * 降级规则（必须安全，不报错）：
 * - 未接线（无 transport）→ adapter_unavailable；
 * - 编码无法解析为数字 SupplierID（如演示编码 `HTL-1001`）→ supplier_not_found；
 * - 网络 / 超时 / 鉴权失败 → 对应错误码；
 * 调用方（useSupplierMetrics）拿到非 ok 时用编码占位，
 * 绝不允许因此让整次查询失败，也不允许回落到演示主档。
 */
export async function fetchSsSupplierProfile(
  supplierCode: string,
  options: FetchSsSupplierProfileOptions = {},
): Promise<Result<SupplierProfile>> {
  const source = SS_SUPPLIER_DOCUMENT_SOURCE;

  if (!options.transport) {
    return {
      ok: false,
      error: {
        code: "adapter_unavailable",
        message: `${MCP_NOT_WIRED}: ${source} 尚未接线，无法解析真实供应商名称`,
        source,
      },
    };
  }

  const supplierId = resolveSsSupplierId(
    supplierCode,
    options.supplierIdByCode,
  );
  if (supplierId === null) {
    return {
      ok: false,
      error: {
        code: "supplier_not_found",
        message: `${source} 无法把供应商编码 "${supplierCode}" 解析为 ss_tool 数字 id（需纯数字编码或显式映射）`,
        source,
      },
    };
  }

  try {
    const payload = await callMcpTool(
      {
        tool: SS_SUPPLIER_DOCUMENT_DESCRIPTOR,
        // 主档与统计窗口无关，这里只为满足 McpRequest 形状，传一个最小窗口
        query: {
          supplierCode,
          window: {
            start: "1970-01-01",
            end: "1970-01-01",
            granularity: "day",
            preset: "custom",
            timezone: "Asia/Shanghai",
          },
        },
        timeoutMs: options.timeoutMs ?? 10000,
        retries: options.retries ?? 1,
        // 实测入参键为小写 `id`
        params: { id: supplierId },
      },
      { endpoint: options.endpoint, transport: options.transport },
    );

    if (!isRecord(payload.raw)) {
      return {
        ok: false,
        error: {
          code: "invalid_payload",
          message: `${source} 响应不是对象信封`,
          source,
        },
      };
    }

    const dug = digPayload(payload.raw);
    if (!dug.ok) return dug;

    const name = readSsSupplierName(dug.value);
    if (!name) {
      return {
        ok: false,
        error: {
          code: "supplier_not_found",
          message: `${source} 未返回供应商 ${supplierId} 的名称（可能不存在或无权限）`,
          source,
        },
      };
    }

    return {
      ok: true,
      value: {
        code: supplierCode,
        name,
        origin: createRealOrigin(source, payload.receivedAt),
      },
    };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const code = /timeout/i.test(message)
      ? "timeout"
      : /401|403|auth/i.test(message)
        ? "auth_failed"
        : "network_error";

    return { ok: false, error: { code, message, source, cause } };
  }
}

/** 主档查询失败时的占位档案（导出给调用方复用，保证降级行为一致） */
export const toFallbackSupplierProfile = fallbackProfile;
