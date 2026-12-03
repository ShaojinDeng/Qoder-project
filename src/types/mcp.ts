import type { AdapterError, DataOrigin, Result, UnknownRecord } from "./common";
import type { MetricDomain, MetricId } from "./metrics";
import type { SupplierQuery } from "./query";

/**
 * MCP 适配模型：多数据源接入与口径对齐的类型契约。
 *
 * 分层原则（详见 SPEC.md）：
 *   MCP 原始响应(RawMcpPayload)
 *     → normalize 归一化(NormalizedRecord[])
 *     → aggregate 确定性聚合(utils)
 *     → MetricValue / SupplierMetricSnapshot
 * 组件只消费最后一层，永远看不到原始 payload。
 */

/** 已登记的 MCP 数据源 ID */
export type McpSourceId =
  | "qwen_hotel_search"
  | "qwen_hotel_order"
  | "backend_distribution_api"
  /** 真实源：ss_tool 验价准确率统计（GetRateAccuracyStatisticsAsync） */
  | "ss_rate_accuracy"
  /** 真实源：ss_tool 验价不准会话明细（GetErrorSession，平铺分页） */
  | "ss_error_session"
  /** 真实源：ss_tool 供应商主档（GetSupplierDocument，主数据查询，不产出指标记录） */
  | "ss_supplier_document"
  /**
   * 真实源：sql_query 准确率模板（SelectDB rateaccuracy）。
   * 提供查价量级分母与准确/不准计数，是准确率绝对值与分时段趋势的权威源。
   */
  | "sql_rate_accuracy"
  | "mock_local";

/** MCP 工具描述 */
export interface McpToolDescriptor {
  sourceId: McpSourceId;
  /** MCP server 名，如 `qwen` */
  server: string;
  /** 工具名，如 `supplier_quality.query` */
  tool: string;
  /** 可读描述 */
  description: string;
  /** 该工具可提供的指标域 */
  domains: MetricDomain[];
  /** 该工具可提供的指标 ID */
  providesMetrics: MetricId[];
  /**
   * 该工具可产出的归一化记录类型。
   *
   * 为什么必须声明：某类记录（如 `search_request`）没有任何**已接通**的源
   * 能产出时，依赖它的指标必须降级为 `no_data`，而不能因为"过滤出 0 条"
   * 就显示成 `0`（SPEC.md：`null ≠ 0`，禁止用 0 兜底）。
   * 不产出明细的源（如主档查询）声明为空数组。
   */
  producesKinds: NormalizedRecordKind[];
  /** 口径版本，用于 schema_mismatch 检测 */
  schemaVersion: string;
  /** 是否可用（鉴权/网络探测结果） */
  available: boolean;
}

/**
 * MCP 调用请求。适配层内部使用，组件不得直接构造。
 */
export interface McpRequest {
  tool: McpToolDescriptor;
  query: SupplierQuery;
  /** 超时毫秒 */
  timeoutMs: number;
  /** 重试次数 */
  retries: number;
  /** 透传参数 */
  params?: UnknownRecord;
}

/**
 * MCP 原始响应（未清洗）。
 * 保留原样是为了：1) 可追溯；2) 口径对齐时能回看源字段。
 */
export interface RawMcpPayload {
  tool: Pick<
    McpToolDescriptor,
    "sourceId" | "server" | "tool" | "schemaVersion"
  >;
  /** 原始 JSON，结构不做假设 */
  raw: UnknownRecord | UnknownRecord[] | null;
  /** 调用耗时 ms */
  latencyMs: number;
  /** 响应时间戳 */
  receivedAt: string;
}

/**
 * 归一化后的明细记录（口径对齐的产物）。
 * 所有聚合函数只接受本结构，保证"同一套字段名、同一种单位、同一个时区"。
 */
export interface NormalizedRecord {
  /** 记录类型，决定 fields 的语义 */
  kind: NormalizedRecordKind;
  supplierCode: string;
  /** 业务归属日期（已统一到查询时区） */
  occurredOn: string;
  /** 关联单据号（PO / 批次 / 工单 / 问题单） */
  refNo?: string;
  /** 归一化后的度量字段，key 见 NORMALIZED_FIELD_KEYS */
  fields: NormalizedFields;
  /** 分类维度（错误分类、品类等） */
  dimensions: Record<string, string>;
  /**
   * 统计权重：一条记录代表的真实事件数。
   *
   * 仅当源数据量超过可拉取上限、需要分层抽样时按「总体 / 样本」校准；
   * 缺省视为 1，即一条记录 = 一次事件。聚合层一律按权重求和，
   * 不得直接数记录条数（见 utils/aggregate 的 eventWeight）。
   */
  weight?: number;
  /** 溯源信息 */
  origin: DataOrigin;
  /** 清洗过程中发生的字段级修正，用于报告附录 */
  cleanups?: FieldCleanup[];
}

export type NormalizedRecordKind =
  /** 一次查价请求（含返回是否有房、报价是否准确） */
  | "search_request"
  /** 一次验价请求（下单前对价格/库存的二次确认） */
  | "price_verify"
  /** 一次下单请求（含成功与否） */
  | "order_request"
  /** 失败或报价不准事件（带阶段、错误分类与归属方） */
  | "failure_event"
  /**
   * 查价缓存命中统计（缓存命中率的分母/分子）。
   * 当前无任何已接通源产出该 kind（dws_hotel_monitor_search_csh_r_i
   * 实测窗口内无数据），靠覆盖度机制自然降级为 no_data。
   */
  | "cache_stat";

/**
 * 归一化度量字段。
 * 约定：数量用 number；比率保留为"原始计数"，比率一律在 utils 里算，
 * 避免各数据源带来的百分比口径不一致。
 */
export interface NormalizedFields {
  /** 批次/订单/单据总数 */
  total?: number;
  /** 合格数 / 按时数 / 关闭数 等"分子" */
  passed?: number;
  /** 缺陷数 / 逾期数 / 未关闭数 等"负向计数" */
  failed?: number;
  /** 数量（件） */
  quantity?: number;
  /** 金额（元，含税口径由 definition 说明） */
  amount?: number;
  /** 时长（天） */
  days?: number;
  /** 时长（小时） */
  hours?: number;
  /** 响应耗时（毫秒） */
  ms?: number;
  /** PPM 等已归一的比率值，仅当源系统只给比率不给计数时使用 */
  rate?: number;
}

/** 字段级清洗记录 */
export interface FieldCleanup {
  field: keyof NormalizedFields | "occurredOn" | "dimensions";
  action: "renamed" | "unit_converted" | "tz_shifted" | "defaulted" | "dropped";
  from?: string;
  to?: string;
  reason: string;
}

/** 字段映射表：把某个 MCP 源的字段名映射到归一化字段 */
export interface FieldMapping {
  sourceId: McpSourceId;
  kind: NormalizedRecordKind;
  /** 源字段名 → 归一化字段名 */
  fields: Record<string, keyof NormalizedFields>;
  /** 源日期字段名 */
  dateField: string;
  /** 源单据号字段名（PO 号 / 批次号 / 问题单号），缺省走常见字段名嗅探 */
  refNoField?: string;
  /** 日期格式，如 `YYYY-MM-DD` / `epoch_ms` */
  dateFormat: string;
  /** 单位换算：源单位 → 归一化单位 */
  unitConversions?: Record<string, number>;
  /** 维度字段映射 */
  dimensions?: Record<string, string>;
  /** 源枚举值 → 内部枚举值 */
  enumMappings?: Record<string, Record<string, string>>;
  /**
   * 统计权重字段名（可选）。
   * 声明后，归一化器把该源字段解析为 NormalizedRecord.weight；
   * 未声明或解析失败时权重缺省为 1（一条记录 = 一次事件）。
   */
  weightField?: string;
}

/** 单个数据源的适配结果 */
export interface SourceFetchResult {
  tool: McpToolDescriptor;
  status: "ok" | "degraded" | "failed";
  records: NormalizedRecord[];
  /** 原始 payload（保留用于追溯，组件不消费） */
  payload?: RawMcpPayload;
  error?: AdapterError;
  /** 清洗统计 */
  stats: {
    received: number;
    accepted: number;
    rejected: number;
    cleanups: number;
  };
  origin: DataOrigin;
}

/** 多源合并后的适配结果 */
export interface AdaptedDataset {
  records: NormalizedRecord[];
  byKind: Partial<Record<NormalizedRecordKind, NormalizedRecord[]>>;
  sources: SourceFetchResult[];
  /**
   * 本次查询中**已接通源**声明可产出的记录类型并集。
   *
   * 只统计 `status !== "failed"` 的源：未接线/探测失败的源不能为其
   * 记录类型背书，否则"没有源能提供查价明细"会被误读成"查价量为 0"。
   * 聚合层据此区分「真 0」与「无数据源覆盖」。
   */
  coveredKinds: NormalizedRecordKind[];
  /** 合并后的整体来源标记 */
  origin: DataOrigin;
  /** 跨源冲突（同一 refNo 在不同源里数值不一致） */
  conflicts: DataConflict[];
}

/** 跨源口径冲突 */
export interface DataConflict {
  refNo: string;
  field: keyof NormalizedFields;
  values: { sourceId: McpSourceId; value: number }[];
  /** 最终采信值 */
  resolved: number;
  /** 采信规则，如 `prefer_primary_source` / `prefer_latest` */
  resolution: string;
}

/**
 * 适配器接口。
 * 每个 MCP 源实现一个 adapter；`mock_local` 用于演示数据与前端自测。
 */
export interface SupplierDataAdapter {
  readonly descriptor: McpToolDescriptor;
  /** 探测可用性（鉴权/网络） */
  probe(): Promise<boolean>;
  /** 拉取并归一化 */
  fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>>;
}

/** 适配层注册表：按指标域路由到具体 adapter */
export interface AdapterRegistry {
  /** 已注册适配器 */
  adapters: SupplierDataAdapter[];
  /** 按域解析适配器（可能多源） */
  resolve(domains: MetricDomain[]): SupplierDataAdapter[];
  /** 是否处于演示模式（全部走 mock_local） */
  demoMode: boolean;
}
