import type {
  AdapterError,
  FieldMapping,
  McpToolDescriptor,
  Result,
  SourceFetchResult,
  SupplierDataAdapter,
  SupplierQuery,
  UnknownRecord,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { extractRows, callMcpTool, MCP_NOT_WIRED } from "./mcpClient";
import { normalizeRecords } from "./normalize";
import { createRealOrigin } from "./demo";
import { QWEN_FIELD_MAPPINGS } from "./fieldMappings";

/**
 * Qwen MCP 适配器骨架（查价域 / 验价下单域）。
 *
 * 这是与后端的对接位：传输层、鉴权、真实工具名在接线时补全，
 * 但"归一化 → 口径对齐"的链路已经写好，接线后无需改聚合与组件层。
 *
 * 未接线时的行为：probe() 返回 false，fetch() 返回
 * adapter_unavailable，由注册表降级到 mock_local（并标记演示数据）。
 */

export interface QwenAdapterOptions {
  endpoint?: string;
  timeoutMs?: number;
  retries?: number;
  /** 接线后由后端会话下发；前端不持久化密钥 */
  transport?: (
    request: Parameters<typeof callMcpTool>[0],
  ) => Promise<UnknownRecord | UnknownRecord[] | null>;
}

function buildDescriptor(
  sourceId: McpToolDescriptor["sourceId"],
  tool: string,
  domains: McpToolDescriptor["domains"],
  providesMetrics: McpToolDescriptor["providesMetrics"],
  description: string,
  producesKinds: McpToolDescriptor["producesKinds"],
): McpToolDescriptor {
  return {
    sourceId,
    server: "qwen",
    tool,
    description,
    domains,
    providesMetrics,
    producesKinds,
    schemaVersion: METRIC_SCHEMA_VERSION,
    available: false,
  };
}

/** 查价域：供应商准确率 / 有效有房率 / 请求量 / 响应耗时 */
export const QWEN_HOTEL_SEARCH_DESCRIPTOR = buildDescriptor(
  "qwen_hotel_search",
  "hotel_search.query",
  ["quality", "conversion", "performance"],
  [
    "search_request_count",
    "search_accuracy_rate",
    "valid_availability_rate",
    "p95_response_ms",
  ],
  "酒店查价请求与返回明细（含报价准确性与响应耗时）",
  ["search_request"],
);

/** 验价与下单域：验价一致率 / 下单成功率 / 不准事件 */
export const QWEN_HOTEL_ORDER_DESCRIPTOR = buildDescriptor(
  "qwen_hotel_order",
  "hotel_order.query",
  ["conversion", "quality"],
  ["price_verify_match_rate", "order_success_rate", "inaccuracy_event_count"],
  "验价与下单明细（含验价拦截原因与出单结果）",
  ["price_verify", "order_request"],
);

/** 通用基类：把 MCP 响应归一化为 NormalizedRecord */
abstract class QwenBaseAdapter implements SupplierDataAdapter {
  abstract readonly descriptor: McpToolDescriptor;

  constructor(protected readonly options: QwenAdapterOptions) {}

  async probe(): Promise<boolean> {
    return Boolean(this.options.transport && this.options.endpoint);
  }

  async fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>> {
    const source = `${this.descriptor.server}/${this.descriptor.tool}`;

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

    try {
      const payload = await callMcpTool(
        {
          tool: this.descriptor,
          query,
          timeoutMs: this.options.timeoutMs ?? 15000,
          retries: this.options.retries ?? 1,
          params: {
            supplier_code: query.supplierCode,
            start_date: query.window.start,
            end_date: query.window.end,
            granularity: query.window.granularity,
            timezone: query.window.timezone ?? "Asia/Shanghai",
          },
        },
        { endpoint: this.options.endpoint, transport: this.options.transport },
      );

      const rows = extractRows(payload);
      if (rows.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 返回空结果`,
          source,
        };
        return { ok: false, error };
      }

      const mapping = this.getMapping();
      if (!mapping) {
        const error: AdapterError = {
          code: "schema_mismatch",
          message: `${source} 缺少字段映射，无法完成口径对齐`,
          source,
        };
        return { ok: false, error };
      }

      const origin = createRealOrigin(source, payload.receivedAt);

      const normalized = normalizeRecords(rows, {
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
        tool: this.descriptor,
        status: allRejected ? "degraded" : "ok",
        records: normalized.records,
        payload,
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

  /** 子类指定使用的字段映射 */
  protected abstract getMapping(): FieldMapping | null;
}

function pickMapping(sourceId: string, kind: string): FieldMapping | null {
  return (
    QWEN_FIELD_MAPPINGS.find(
      (m) => m.sourceId === sourceId && m.kind === kind,
    ) ?? null
  );
}

export class QwenHotelSearchAdapter extends QwenBaseAdapter {
  readonly descriptor = QWEN_HOTEL_SEARCH_DESCRIPTOR;

  protected getMapping() {
    return pickMapping(this.descriptor.sourceId, "search_request");
  }
}

export class QwenHotelOrderAdapter extends QwenBaseAdapter {
  readonly descriptor = QWEN_HOTEL_ORDER_DESCRIPTOR;

  protected getMapping() {
    return pickMapping(this.descriptor.sourceId, "price_verify");
  }
}
