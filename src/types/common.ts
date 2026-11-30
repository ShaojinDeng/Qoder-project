/**
 * 跨领域的基础类型与数据来源标记。
 *
 * 规范要点（详见 SPEC.md）：
 * 1. 任何展示到看板/报告上的数值，都必须能追溯到 `DataOrigin`；
 * 2. 演示数据与真实数据在类型层面就必须区分开，不允许"看起来像真的"。
 */

/** 数据来源类别 */
export type DataProvenance =
  /** 真实数据：来自 MCP / 后端接口，已完成口径对齐 */
  | "real"
  /** 演示数据：本地构造，UI 必须显式标注 [演示数据] */
  | "demo"
  /** 混合：主数据真实，但存在以演示数据补齐的字段 */
  | "mixed";

/**
 * 数据来源与新鲜度信息。
 * 组件不得自行推断来源，必须读取本结构。
 */
export interface DataOrigin {
  provenance: DataProvenance;
  /** 真实来源标识，例如 `mcp:qwen/supplier_quality.query` */
  source?: string;
  /** 数据抓取时间（ISO 8601 字符串，UTC） */
  fetchedAt?: string;
  /**
   * 演示数据标注文案。当 provenance 含 demo 时必须存在，
   * 统一取自 `DEMO_DATA_TAG`，禁止在组件里硬编码字面量。
   */
  demoTag?: string;
  /** 数据口径版本，用于报告中声明"本次复盘依据的口径" */
  schemaVersion?: string;
}

/** ISO 8601 日期字符串，例如 `2026-11-01` */
export type ISODate = string;

/** ISO 8601 时间戳字符串，例如 `2026-11-01T08:30:00.000Z` */
export type ISODateTime = string;

/** 供应商编码（业务主键，字符串以保持前导零） */
export type SupplierCode = string;

/** 通用 ID */
export type EntityId = string;

/** 可空数值：null 表示"无数据"，与 0 严格区分 */
export type NullableNumber = number | null;

/** 通用键值对，用于承载未建模的扩展字段 */
export type UnknownRecord = Record<string, unknown>;

/**
 * 统一的结果包装：适配层与工具函数一律返回该结构，
 * 避免用抛异常来表达"数据为空/降级"这类业务态。
 */
export type Result<T, E = AdapterError> =
  { ok: true; value: T } | { ok: false; error: E };

/** 适配层错误 */
export interface AdapterError {
  code: AdapterErrorCode;
  message: string;
  /** 触发错误的 MCP server / tool，便于定位 */
  source?: string;
  cause?: unknown;
}

export type AdapterErrorCode =
  | "adapter_unavailable"
  | "auth_failed"
  | "network_error"
  | "timeout"
  | "invalid_payload"
  | "supplier_not_found"
  | "empty_result"
  | "schema_mismatch"
  | "unknown";
