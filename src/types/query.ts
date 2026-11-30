import type { AdapterError, ISODate, SupplierCode } from "./common";
import type { MetricDomain } from "./metrics";

/**
 * 查询入参模型：看板的一切数据请求都必须由本文件的结构描述，
 * 组件不得直接把裸字符串/裸日期透传给适配层。
 */

/** 趋势聚合粒度 */
export type TimeGranularity = "day" | "week" | "month" | "quarter";

/** 时间窗口快捷预设 */
export type TimeWindowPreset =
  "last_7d" | "last_30d" | "last_90d" | "last_12m" | "ytd" | "custom";

/** 时间窗口（闭区间，含首尾两天） */
export interface TimeWindow {
  /** 起始日期，ISO 8601，例如 2026-08-01 */
  start: ISODate;
  /** 结束日期，ISO 8601，例如 2026-10-31 */
  end: ISODate;
  /** 趋势图的聚合粒度 */
  granularity: TimeGranularity;
  /** 该窗口是如何产生的，用于报告复现 */
  preset: TimeWindowPreset;
  /** IANA 时区，默认 Asia/Shanghai */
  timezone?: string;
}

/** 对比周期模式 */
export type CompareMode =
  /** 不做对比 */
  | "none"
  /** 与紧邻的上一个等长周期对比（环比） */
  | "previous_period";

/** 看板查询参数 */
export interface SupplierQuery {
  supplierCode: SupplierCode;
  window: TimeWindow;
  /** 需要拉取的指标域，缺省表示全部 */
  domains?: MetricDomain[];
  /** 对比周期模式，缺省视为 "none" */
  compareMode?: CompareMode;
  /** 透传给 MCP 的额外过滤条件（保持不透明，避免适配层被业务耦合） */
  extraFilters?: Record<string, string | number | boolean>;
}

/**
 * 查询入参的统一别名。
 * 页面与状态层一律使用 `QueryParams`，适配层内部使用 `SupplierQuery`，
 * 二者是同一结构，避免两套入参模型漂移。
 */
export type QueryParams = SupplierQuery;

/** 查询状态机 */
export type QueryStatus =
  | "idle"
  | "loading"
  | "success"
  /** 部分数据源失败，已降级展示 */
  | "partial"
  | "error";

/**
 * 查询结果包装。
 * 注意：partial 时 `errors` 非空，UI 必须把失败的数据源显式呈现出来，
 * 不允许静默把缺失当作 0。
 */
export interface QueryOutcome<T> {
  status: QueryStatus;
  query: QueryParams;
  data?: T;
  errors: AdapterError[];
  /** 本次查询实际命中的数据源与新鲜度 */
  sources: string[];
  /** 结果为空（数据源可用但窗口内无记录） */
  isEmpty?: boolean;
}
