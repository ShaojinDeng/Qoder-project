import type {
  AdapterError,
  ISODate,
  McpToolDescriptor,
  Result,
  SourceFetchResult,
  SupplierDataAdapter,
  SupplierQuery,
  UnknownRecord,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { addDays, windowDays } from "@/utils/time";
import { callMcpTool, MCP_NOT_WIRED, type McpTransport } from "./mcpClient";
import { normalizeRecords } from "./normalize";
import { createRealOrigin } from "./demo";
import { findFieldMapping } from "./fieldMappings";
import {
  parseMarkdownTable,
  readDateCell,
  readDateTimeCell,
  readNumericCell,
} from "./markdownTable";
import { resolveSsSupplierId, SS_DEFAULT_UTC_OFFSET } from "./ssAdapter";
import { buildStrataPlans, mapWithConcurrency } from "./ssErrorSessionAdapter";

/**
 * sql_query 真实适配器（SelectDB rateaccuracy 模板）。
 *
 * 两条取数路径（同一个 server，两个 tool）：
 *
 * **主路径：裸 SQL `query_rate_accuracy`**，按日聚合一次取回整个窗口：
 *   `| stat_date | total_cnt | accurate_cnt | problem_cnt |`
 * 实测优势（2026-11，供应商 1589，30 天窗口）：
 *   - 27ms 返回 30 行，而模板 8 需要 5 次分片调用、约 2.5s；
 *   - **不受 200 行静默截断限制**（该限制只在模板引擎侧），窗口可以放到 31 天；
 *   - 按日聚合的行数 = 天数，天然远小于任何截断阈值。
 *
 * **回退路径：模板 `template_rate_accuracy`**（裸 SQL 失败时启用）：
 *   - 模板 4「供应商准确率概览」：整窗口一行汇总
 *     `| SupplierID | 总请求数 | 准确数 | 问题数 | 准确率% | 独立Session数 | 涉及机构号数 |`
 *   - 模板 8「按小时趋势」：每小时一行
 *     `| 时间段 | 总请求数 | 准确数 | 问题数 | 准确率% |`
 *
 * 为什么保留回退而不是只留裸 SQL：裸 SQL 依赖表名与列名，源侧改表结构时会整体失效；
 * 模板是网关维护的稳定契约。两条路径互为冗余，任一条失败都不至于让看板空掉。
 *
 * 为什么需要它（2026-11 实测）：ss_tool 的 GetErrorSession 只有"不准事件"分子，
 * 没有请求分母，导致供应商准确率与查价量级无法计算。本源补上分母，
 * 是 `search_request_count` / `search_accuracy_rate` 的权威源。
 *
 * 四个必须兜住的源特性：
 * 1. 网关把结果渲染成 **Markdown 表格文本**（不是 JSON），
 *    transport 必须用 `contentMode: "text"`，解析交给 markdownTable；
 * 2. 网关对 `notifications/initialized` 返回 404，
 *    transport 必须 `skipInitializedNotification: true`；
 * 3. **模板路径**的结果在 200 行处静默截断（`共 N 条记录` 同样报 200，无法自证），
 *    因此模板 8 必须按 ≤7 天分片（7×24=168 行 < 200），
 *    并用「Σ分片总请求数 == 模板 4 整窗口总请求数」做交叉校验，
 *    不一致即判 degraded 并显式告警，绝不静默少算；
 * 4. 网关对慢查询直接回 **504**，因此裸 SQL 必须同时限制窗口天数
 *    （`SQL_MAX_BARE_WINDOW_DAYS`）与超时（`SQL_BARE_TIMEOUT_MS` < 网关 30s），
 *    把慢查询挡在客户端而不是等网关掐断。
 *
 * 记录构造（让既有的"按权重求和"聚合口径直接复用）：
 * 源的一行是**聚合计数**而非逐条明细。适配器把每个时间桶拆成两条记录：
 *   准确（weight = 准确数，accurate = Y）与不准（weight = 问题数，accurate = N）。
 * 于是 Σweight = 总请求数，加权占比 = 准确率%，可与源侧 `准确率%` 交叉校验。
 * 计数为 0 的一侧**不产出记录**（避免 weight=0 被归一化器丢弃后产生噪声清洗日志）。
 *
 * 准确率判定口径（2026-11 实测三条路径交叉验证）：
 *   模板 4「准确数」4224 == 裸 SQL `issue_id = 0` 计数 4224 == 含 1001/1002 的计数 4224，
 *   故准确判定采用 `issue_id = 0`（字典中 1001/1002 标注"视为准确"，实测该供应商无此类记录，
 *   两种写法等价；取更严格的 `= 0` 以便与模板逐位对齐）。
 *
 * 口径边界：本源没有耗时、有房、验价、下单字段 ⇒ P95、验价一致率、
 * 下单成功率等指标继续走 no_data 安全降级（null，不用 0 兜底）。
 *
 * 分层约束（SPEC.md §6）：本文件只做取数、解析与口径对齐，不做比率计算；
 * 网络调用只经由 mcpClient.callMcpTool；业务态一律返回 Result，不抛异常。
 */

/** 源标识：与 PRIMARY_SOURCES / createRealOrigin 保持一致 */
export const SQL_RATE_ACCURACY_SOURCE = "sql_query/template_rate_accuracy";

/** 裸 SQL 工具名（与模板工具同一 server，不同 tool） */
export const SQL_BARE_TOOL = "query_rate_accuracy";

/**
 * 准确率明细表名。
 *
 * 故意**不**做成可配置项：SQL 是字符串拼接的，任何外部可控的表名/列名
 * 都是注入面。表名写死在代码里，供应商 ID 经 `resolveSsSupplierId`
 * 校验为有限正整数，日期经 `isIsoDate` 校验为 `YYYY-MM-DD`，
 * 因此拼出来的语句里不存在未经验证的外部输入。
 */
export const SQL_RATE_ACCURACY_TABLE = "rate_accuracy_supplier";

/** 模板 ID：供应商准确率概览（整窗口一行汇总） */
export const SQL_TEMPLATE_OVERVIEW = 4;

/** 模板 ID：按小时趋势 */
export const SQL_TEMPLATE_HOURLY = 8;

/**
 * 模板 8 单次调用的最大天数。
 * 源在 200 行处静默截断，按小时一行 ⇒ 7 天 = 168 行是唯一安全的上界。
 */
export const SQL_MAX_SHARD_DAYS = 7;

/**
 * 裸 SQL 单次调用的最大窗口天数。
 *
 * 上界由**网关慢查询 504** 决定，不是行数截断（裸 SQL 不受 200 行限制）。
 * 实测 30 天窗口 27ms 返回，31 天留一天余量；超出则分片并发。
 */
export const SQL_MAX_BARE_WINDOW_DAYS = 31;

/**
 * 裸 SQL 的超时上限（毫秒）。
 *
 * 必须**小于网关的 30s 慢查询阈值**：客户端先超时才能拿到明确的 `timeout`
 * 错误码并回退到模板路径；等网关掐断只会得到一个难以归因的 504。
 */
export const SQL_BARE_TIMEOUT_MS = 25_000;

/** 分片并发上限（实测网关稳定，串行慢 3 倍以上） */
export const SQL_MAX_CONCURRENCY = 4;

/**
 * 裸 SQL 用来表达「窗口内确实没有记录」的原因前缀。
 *
 * 为什么不直接返回 Result：`BareSqlAttempt` 只区分"成功"与"换模板路径"，
 * 而"零行"既不是成功（没数据可归一化）也不该换路径（模板读同一张表，
 * 只会再花几秒得出同样结论）。用一个显式前缀把它从 fallback 里分出来，
 * 让 fetch() 短路成 `empty_result`，比给联合类型再加一个分支更贴合调用点。
 */
const EMPTY_RESULT_PREFIX = "EMPTY:";

/** 源列名 → 内部语义。按名字取列，绝不假设列顺序 */
const COL = {
  bucket: ["时间段", "统计时间", "时间"],
  total: ["总请求数", "请求总数", "总数"],
  accurate: ["准确数", "准确请求数"],
  problem: ["问题数", "不准数"],
} as const satisfies Record<string, readonly string[]>;

/** 裸 SQL 日聚合结果的列名 → 内部语义（同样按名字取列） */
const DAILY_COL = {
  date: ["stat_date", "统计日期", "日期"],
  total: ["total_cnt", "总请求数", "请求总数"],
  accurate: ["accurate_cnt", "准确数"],
  problem: ["problem_cnt", "问题数", "不准数"],
} as const satisfies Record<string, readonly string[]>;

export const SQL_RATE_ACCURACY_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "sql_rate_accuracy",
  server: "sql_query",
  tool: "template_rate_accuracy",
  description:
    "SelectDB 准确率源（裸 SQL 按日聚合为主，模板概览 + 按小时趋势为回退），提供验价回源样本的请求分母、准确/不准计数与分时段趋势；无耗时、验价与下单字段",
  domains: ["quality", "conversion"],
  providesMetrics: ["search_request_count", "search_accuracy_rate"],
  producesKinds: ["search_request"],
  schemaVersion: METRIC_SCHEMA_VERSION,
  available: false,
};

/**
 * 裸 SQL 调用的 descriptor。
 *
 * 为什么要单独一份：`McpToolDescriptor.tool` 是单个字符串，而
 * `callMcpTool` 正是用它作为 JSON-RPC 的 `params.name`。
 * 同一适配器要在两个 tool 之间切换，只能按调用替换 descriptor。
 * `sourceId` / `server` / `schemaVersion` 与主 descriptor 保持一致，
 * 因此溯源附录、PRIMARY_SOURCES 采信与口径版本检测都不受影响。
 */
export const SQL_BARE_DESCRIPTOR: McpToolDescriptor = {
  ...SQL_RATE_ACCURACY_DESCRIPTOR,
  tool: SQL_BARE_TOOL,
};

export interface SqlRateAccuracyAdapterOptions {
  /** sql_query MCP 端点（同源代理前缀，见 vite.config.ts） */
  endpoint?: string;
  /**
   * 传输层；缺省时 probe() 返回 false，注册表据此显式降级。
   * 必须是 `contentMode:"text"` + `skipInitializedNotification:true` 的实例，
   * 原因见文件头（网关返回 Markdown 文本，且对 initialized 通知回 404）。
   */
  transport?: McpTransport;
  timeoutMs?: number;
  retries?: number;
  /** 模板 8 单次调用的最大天数，默认 7（受 200 行截断约束） */
  maxShardDays?: number;
  /**
   * 裸 SQL 单次调用的最大窗口天数，默认 31（受网关慢查询 504 约束）。
   * 调小可以进一步压低单次查询成本，代价是分片数与请求数上升。
   */
  maxBareWindowDays?: number;
  /** 裸 SQL 超时毫秒，默认 25000（必须小于网关 30s 慢查询阈值） */
  bareTimeoutMs?: number;
  /**
   * 是否启用裸 SQL 主路径，默认 true。
   * 置 false 可强制只走模板路径（源侧改表结构导致裸 SQL 失效时的应急开关）。
   */
  preferBareSql?: boolean;
  /** 分片并发上限 */
  concurrency?: number;
  /** 供应商编码 → 数字 SupplierID 的显式映射（优先于纯数字解析） */
  supplierIdByCode?: Record<string, number>;
}

/** 一次模板调用解析出的行计数 */
interface RowCounts {
  /** 桶起始时间（带 +08:00 偏移的 ISO 串）；概览模板为 null */
  bucketAt: string | null;
  total: number | null;
  accurate: number | null;
  problem: number | null;
}

/** 一次裸 SQL 日聚合调用解析出的单日计数 */
interface DailyCounts {
  /** 归属日（`YYYY-MM-DD`，源侧 log_time 已是 Asia/Shanghai 墙上时间） */
  date: ISODate;
  total: number | null;
  accurate: number | null;
  problem: number | null;
}

/** 裸 SQL 日聚合的解析结果（含用于自证截断的声明行数） */
export interface DailyAggregateTable {
  rows: DailyCounts[];
  /** 框定文案 `共 N 条记录` 声明的行数；解析不出为 null */
  declaredRowCount: number | null;
  /** 表头里是否存在日期列：区分"窗口内没数据"与"源改了列名" */
  hasDateColumn: boolean;
}

/** 日期字符串校验：只接受 `YYYY-MM-DD`，拼进 SQL 前必须过这一关 */
function isIsoDate(value: string): value is ISODate {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * 拼按日聚合的准确率 SQL。
 *
 * 参数校验失败返回 null（调用方直接回退模板路径），
 * 绝不把未校验的输入拼进 SQL 字符串。
 */
export function buildDailyAggregateSql(
  supplierId: number,
  start: ISODate,
  end: ISODate,
): string | null {
  if (!Number.isInteger(supplierId) || supplierId <= 0) return null;
  if (!isIsoDate(start) || !isIsoDate(end)) return null;

  return [
    "SELECT DATE_FORMAT(log_time, '%Y-%m-%d') AS stat_date,",
    "COUNT(*) AS total_cnt,",
    // 准确判定口径见文件头：issue_id = 0，与模板 4「准确数」实测逐位一致
    "SUM(CASE WHEN issue_id = 0 THEN 1 ELSE 0 END) AS accurate_cnt,",
    "SUM(CASE WHEN issue_id <> 0 THEN 1 ELSE 0 END) AS problem_cnt",
    `FROM ${SQL_RATE_ACCURACY_TABLE}`,
    `WHERE supplier_id = ${supplierId}`,
    `AND log_time >= '${start} 00:00:00'`,
    `AND log_time <= '${end} 23:59:59'`,
    "GROUP BY DATE_FORMAT(log_time, '%Y-%m-%d')",
    "ORDER BY stat_date",
  ].join(" ");
}

/**
 * 解析裸 SQL 日聚合返回的 Markdown 表格。
 *
 * 与模板路径同样严格：解析不出表格 → Result 失败（调用方映射为 invalid_payload
 * 并回退模板），不返回空数组冒充"窗口内没有数据"。
 *
 * 额外返回两个自证信号：
 * - `declaredRowCount`：源在框定文案里声明的行数，与实际解析行数比对可发现截断；
 * - `hasDateColumn`：表头里有没有日期列。**这一项决定"零行"的含义**——
 *   有日期列的零行 = 窗口内确实没有该供应商的记录；
 *   没有日期列的零行 = 源改了列名（或返回了别的表），必须回退模板路径，
 *   否则会把"契约漂移"静默呈现成"供应商没流量"。
 */
export function parseDailyAggregateRows(
  raw: unknown,
): Result<DailyAggregateTable> {
  const text =
    typeof raw === "object" && raw !== null && "text" in raw
      ? (raw as UnknownRecord).text
      : raw;

  const parsed = parseMarkdownTable(text);
  if (!parsed.ok) return parsed;

  const rows: DailyCounts[] = [];

  for (const row of parsed.value.rows) {
    const total = readNumericCell(readColumn(row, DAILY_COL.total));
    const accurate = readNumericCell(readColumn(row, DAILY_COL.accurate));
    const problem = readNumericCell(readColumn(row, DAILY_COL.problem));

    if (total === null && accurate === null && problem === null) continue;

    // 日期列是日聚合的归属键：读不出来的行无法归桶，宁可丢弃也不猜
    const withOffset = readDateCell(
      readColumn(row, DAILY_COL.date),
      SS_DEFAULT_UTC_OFFSET,
    );
    if (withOffset === null) continue;

    rows.push({
      date: datePartOf(withOffset),
      total,
      accurate,
      problem,
    });
  }

  const normalizedHeaders = parsed.value.headers.map((header) =>
    header.replace(/\s/g, ""),
  );

  return {
    ok: true,
    value: {
      rows,
      declaredRowCount: parsed.value.declaredRowCount,
      hasDateColumn: DAILY_COL.date.some((name) =>
        normalizedHeaders.includes(name),
      ),
    },
  };
}

/** 按名字读列：源列顺序随模板变化，硬编码下标会造成静默错账 */
function readColumn(
  row: UnknownRecord,
  candidates: readonly string[],
): unknown {
  for (const name of candidates) {
    for (const key of Object.keys(row)) {
      // 网关偶尔在表头里塞全角空格，统一去空白后比较
      if (key.replace(/\s/g, "") === name) return row[key];
    }
  }
  return undefined;
}

/**
 * 把 Markdown 文本解析成行计数。
 *
 * 解析不出表格 → 返回 Result 失败（调用方映射为 invalid_payload），
 * 不返回空数组冒充"窗口内没有数据"——那会把网关故障误报成供应商无流量。
 */
export function parseRateAccuracyRows(
  raw: unknown,
  withBucket: boolean,
): Result<RowCounts[]> {
  const text =
    typeof raw === "object" && raw !== null && "text" in raw
      ? (raw as UnknownRecord).text
      : raw;

  const parsed = parseMarkdownTable(text);
  if (!parsed.ok) return parsed;

  const rows: RowCounts[] = [];

  for (const row of parsed.value.rows) {
    const total = readNumericCell(readColumn(row, COL.total));
    const accurate = readNumericCell(readColumn(row, COL.accurate));
    const problem = readNumericCell(readColumn(row, COL.problem));

    // 三个计数全不可解析 ⇒ 这不是数据行（可能是网关附带的说明表），跳过
    if (total === null && accurate === null && problem === null) continue;

    const bucketAt = withBucket
      ? readDateTimeCell(readColumn(row, COL.bucket), SS_DEFAULT_UTC_OFFSET)
      : null;

    if (withBucket && bucketAt === null) {
      // 趋势模板必须能定位时间桶，否则该行无法归属，宁可丢弃也不猜
      continue;
    }

    rows.push({ bucketAt, total, accurate, problem });
  }

  return { ok: true, value: rows };
}

/**
 * 把窗口切成 ≤maxShardDays 天的连续分片（闭区间、首尾相接、不重叠）。
 *
 * 分片是模板 8 的**硬性**要求：源在 200 行处静默截断且不报错，
 * 按小时一行时只有 ≤7 天才能保证不丢数据。
 */
export function buildShardRanges(
  window: { start: ISODate; end: ISODate },
  maxShardDays: number = SQL_MAX_SHARD_DAYS,
): { start: ISODate; end: ISODate }[] {
  const span = windowDays({ ...window, granularity: "day", preset: "custom" });
  if (span <= 0) return [];

  const size = Math.max(1, Math.floor(maxShardDays));
  const shards: { start: ISODate; end: ISODate }[] = [];

  for (let offset = 0; offset < span; offset += size) {
    const start = addDays(window.start, offset);
    const endCandidate = addDays(start, size - 1);
    shards.push({
      start,
      end: endCandidate > window.end ? window.end : endCandidate,
    });
  }

  return shards;
}

/** 源时间格式：`yyyy-MM-dd HH:mm:ss` */
function toSqlTime(date: ISODate, endOfDay: boolean): string {
  return `${date} ${endOfDay ? "23:59:59" : "00:00:00"}`;
}

/** 某个桶的日期部分（`yyyy-MM-dd`），用于把小时行归并到日 */
function datePartOf(bucketAt: string): ISODate {
  return bucketAt.slice(0, 10);
}

/** 桶日期 → 累计计数（两条取数路径共用的中间态） */
type BucketMap = Map<
  ISODate,
  { total: number; accurate: number; problem: number }
>;

/** 把桶计数累加进去（同一日多次命中时分片结果相加） */
function accumulateBucket(
  buckets: BucketMap,
  date: ISODate,
  counts: {
    total: number | null;
    accurate: number | null;
    problem: number | null;
  },
): void {
  const entry = buckets.get(date) ?? { total: 0, accurate: 0, problem: 0 };
  entry.total += counts.total ?? 0;
  entry.accurate += counts.accurate ?? 0;
  entry.problem += counts.problem ?? 0;
  buckets.set(date, entry);
}

/**
 * 把日桶拆成"准确 / 不准"两条加权记录。
 *
 * 为什么拆两条而不是给记录加计数字段：既有的聚合口径是"按 weight 求和 +
 * 按维度取值筛选"（见 utils/aggregate 的 weightByFlag / dimensionRate），
 * 拆成两条后 Σweight 恒等于总请求数，加权占比恒等于准确率%，
 * 无需为本源单开一套聚合分支。
 *
 * 计数缺失时优先用「总数 - 另一侧」补全，仍缺则该侧不产出记录；
 * 计数为 0 的一侧也不产出记录（避免 weight=0 被归一化器丢弃后产生噪声清洗日志）。
 */
function buildWeightedInputs(buckets: BucketMap): {
  inputs: UnknownRecord[];
  /** 各桶总请求数之和 */
  bucketTotal: number;
  /** 成功拆解为"准确 + 不准"的请求数之和 */
  decomposedTotal: number;
} {
  const inputs: UnknownRecord[] = [];
  let bucketTotal = 0;
  let decomposedTotal = 0;

  for (const date of [...buckets.keys()].sort()) {
    const entry = buckets.get(date);
    if (!entry) continue;

    bucketTotal += entry.total;
    const bucketAt = `${date}T00:00:00${SS_DEFAULT_UTC_OFFSET}`;

    const accurate =
      entry.accurate ||
      (entry.problem ? Math.max(0, entry.total - entry.problem) : 0);
    const problem =
      entry.problem ||
      (entry.accurate ? Math.max(0, entry.total - entry.accurate) : 0);
    decomposedTotal += accurate + problem;

    if (accurate > 0) {
      inputs.push({
        sqlBucketAt: bucketAt,
        sqlEventWeight: accurate,
        sqlAccurate: "Y",
      });
    }
    if (problem > 0) {
      inputs.push({
        sqlBucketAt: bucketAt,
        sqlEventWeight: problem,
        sqlAccurate: "N",
      });
    }
  }

  return { inputs, bucketTotal, decomposedTotal };
}

/**
 * 裸 SQL 路径的一次尝试结果。
 *
 * 用判别联合而不是抛异常：`fallback` 不是故障，是"这条路走不通，换模板路径"
 * 的正常控制流；把它做成异常会让 catch 分支同时承担"真故障"与"换路"两种语义。
 */
type BareSqlAttempt =
  | { kind: "success"; result: SourceFetchResult }
  | { kind: "fallback"; reason: string };

/** 裸 SQL 取数所需的上下文（由 fetch() 统一解析后传入，避免重复校验） */
interface BareSqlContext {
  query: SupplierQuery;
  mapping: NonNullable<ReturnType<typeof findFieldMapping>>;
  supplierId: number;
  source: string;
  concurrency: number;
  maxBareWindowDays: number;
  bareTimeoutMs: number;
  retries: number;
}

/** sql_query 准确率模板适配器（查价量级与供应商准确率的权威分母源） */
export class SqlRateAccuracyAdapter implements SupplierDataAdapter {
  readonly descriptor: McpToolDescriptor = SQL_RATE_ACCURACY_DESCRIPTOR;

  constructor(private readonly options: SqlRateAccuracyAdapterOptions = {}) {}

  async probe(): Promise<boolean> {
    return Boolean(this.options.transport);
  }

  async fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>> {
    const source = SQL_RATE_ACCURACY_SOURCE;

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
        message: `${source} 无法把供应商编码 "${query.supplierCode}" 解析为数字 SupplierID（需纯数字编码或显式映射）`,
        source,
      };
      return { ok: false, error };
    }

    const mapping = findFieldMapping("sql_rate_accuracy", "search_request");
    if (!mapping) {
      const error: AdapterError = {
        code: "schema_mismatch",
        message: `${source} 缺少字段映射，无法完成口径对齐`,
        source,
      };
      return { ok: false, error };
    }

    const timeoutMs = this.options.timeoutMs ?? 20000;
    const retries = this.options.retries ?? 1;
    const concurrency = this.options.concurrency ?? SQL_MAX_CONCURRENCY;
    const maxShardDays = this.options.maxShardDays ?? SQL_MAX_SHARD_DAYS;
    const maxBareWindowDays =
      this.options.maxBareWindowDays ?? SQL_MAX_BARE_WINDOW_DAYS;
    const bareTimeoutMs = this.options.bareTimeoutMs ?? SQL_BARE_TIMEOUT_MS;
    const preferBareSql = this.options.preferBareSql ?? true;
    const { window } = query;

    try {
      // 主路径：裸 SQL 按日聚合。失败（超时 / 504 / 列名漂移 / 解析不出表格）
      // 时 fall through 到模板路径，两条路径互为冗余，任一条挂掉看板都不空。
      if (preferBareSql) {
        const attempt = await this.fetchViaBareSql({
          query,
          mapping,
          supplierId,
          source,
          concurrency,
          maxBareWindowDays,
          bareTimeoutMs,
          retries,
        });

        if (attempt.kind === "success") {
          return { ok: true, value: attempt.result };
        }

        // 裸 SQL 明确告知"窗口内没有记录"时不必再走模板：
        // 两者读的是同一张表，模板只会重复一次昂贵查询得出同样结论。
        if (attempt.reason.startsWith(EMPTY_RESULT_PREFIX)) {
          return {
            ok: false,
            error: {
              code: "empty_result",
              message: `${source} ${attempt.reason.slice(EMPTY_RESULT_PREFIX.length)}`,
              source,
            },
          };
        }
      }

      const callTemplate = async (
        templateId: number,
        start: ISODate,
        end: ISODate,
      ): Promise<{ rows: RowCounts[]; receivedAt: string }> => {
        const payload = await callMcpTool(
          {
            tool: this.descriptor,
            query,
            timeoutMs,
            retries,
            params: {
              ...(query.extraFilters ?? {}),
              template_id: templateId,
              // chart:"none" 关闭网关的图表渲染，只回表格文本
              chart: "none",
              params: {
                supplierId,
                beginTime: toSqlTime(start, false),
                endTime: toSqlTime(end, true),
              },
            },
          },
          {
            endpoint: this.options.endpoint,
            transport: this.options.transport,
          },
        );

        const parsed = parseRateAccuracyRows(
          payload.raw,
          templateId === SQL_TEMPLATE_HOURLY,
        );
        if (!parsed.ok) throw new Error(parsed.error.message);

        return { rows: parsed.value, receivedAt: payload.receivedAt };
      };

      // 模板 4：整窗口权威汇总，既是数据也是分片结果的交叉校验基准
      const overview = await callTemplate(
        SQL_TEMPLATE_OVERVIEW,
        window.start,
        window.end,
      );

      // 表格解析成功但一行数据都没有 ⇒ 该供应商在窗口内确实无记录。
      // 这与"网关返回了错误文案"是两回事：后者在 parseRateAccuracyRows 里
      // 就已抛错并映射为 invalid_payload，不会被误判成空结果。
      if (overview.rows.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 概览模板在窗口内没有返回该供应商的任何记录`,
          source,
        };
        return { ok: false, error };
      }

      const overviewTotal = overview.rows[0].total;

      if (overviewTotal === null) {
        const error: AdapterError = {
          code: "invalid_payload",
          message: `${source} 概览模板未返回可解析的总请求数（表头缺少「总请求数」列？）`,
          source,
        };
        return { ok: false, error };
      }

      if (overviewTotal === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内该供应商没有任何验价回源请求记录`,
          source,
        };
        return { ok: false, error };
      }

      // 按趋势粒度选择取数策略：
      //   day      → 模板 8 分片（小时行归并到日）
      //   其他粒度 → 模板 4 逐桶调用（每桶一次权威汇总）
      const perDay = window.granularity === "day";

      /** 桶日期 → 累计计数（与裸 SQL 路径共用同一套归桶口径） */
      const buckets: BucketMap = new Map();

      let lastReceivedAt = overview.receivedAt;

      if (perDay) {
        const shards = buildShardRanges(window, maxShardDays);
        const results = await mapWithConcurrency(shards, concurrency, (shard) =>
          callTemplate(SQL_TEMPLATE_HOURLY, shard.start, shard.end),
        );

        for (const result of results) {
          if (result.receivedAt > lastReceivedAt)
            lastReceivedAt = result.receivedAt;
          for (const row of result.rows) {
            if (row.bucketAt === null) continue;
            accumulateBucket(buckets, datePartOf(row.bucketAt), row);
          }
        }
      } else {
        // 桶区间由 buildStrataPlans 给出：首尾相接、不重叠、且被窗口夹紧，
        // 因此各桶权威汇总相加 == 整窗口汇总（交叉校验成立的前提）
        const plans = buildStrataPlans(window, Number.MAX_SAFE_INTEGER);
        const results = await mapWithConcurrency(plans, concurrency, (plan) =>
          callTemplate(SQL_TEMPLATE_OVERVIEW, plan.start, plan.end),
        );

        results.forEach((result, index) => {
          if (result.receivedAt > lastReceivedAt)
            lastReceivedAt = result.receivedAt;
          // 概览模板一次只回一行；多行时按计数求和，避免静默丢弃
          const merged: RowCounts = {
            bucketAt: null,
            total: null,
            accurate: null,
            problem: null,
          };
          for (const row of result.rows) {
            merged.total = (merged.total ?? 0) + (row.total ?? 0);
            merged.accurate = (merged.accurate ?? 0) + (row.accurate ?? 0);
            merged.problem = (merged.problem ?? 0) + (row.problem ?? 0);
          }
          if (merged.total !== null) {
            accumulateBucket(buckets, plans[index].start, merged);
          }
        });
      }

      if (buckets.size === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内没有可归属到时间桶的请求记录`,
          source,
        };
        return { ok: false, error };
      }

      // 每个桶拆成"准确 / 不准"两条加权记录，Σweight 恒等于该桶总请求数。
      // 与裸 SQL 路径共用 buildWeightedInputs，保证两条路径的记录形态完全一致，
      // 上层聚合与趋势组件因此不需要知道数据是从哪条路径来的。
      // 注意：某桶总请求数为 0 时两侧计数都是 0，不会产出记录，
      // 该桶在趋势图上呈现为断点（null）而不是 0——与"准确率无定义"一致。
      const {
        inputs,
        /** 分片汇总口径的总请求数，用于交叉校验 */
        bucketTotal: shardTotal,
        /** 成功拆解为"准确 + 不准"的请求数，用于交叉校验 */
        decomposedTotal,
      } = buildWeightedInputs(buckets);

      // 交叉校验：分时段拆解出的请求数必须等于概览模板的权威总数。
      // 源侧的 200 行截断是**静默**的（`共 N 条记录` 同样报 200，无法自证），
      // 只有这个减法能发现它；不一致时判 degraded 并显式告警，绝不静默少算。
      const inconsistent = decomposedTotal !== overviewTotal;

      if (inputs.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内没有可解析的请求计数`,
          source,
        };
        return { ok: false, error };
      }

      const origin = createRealOrigin(source, lastReceivedAt);

      const normalized = normalizeRecords(inputs, {
        mapping,
        supplierCode: query.supplierCode,
        timezone: window.timezone ?? "Asia/Shanghai",
        origin,
        windowStart: window.start,
        windowEnd: window.end,
      });

      const result: SourceFetchResult = {
        tool: { ...this.descriptor, available: true },
        // 截断/口径不齐时降级但保留已取回的数据，并在横幅里说明
        status: inconsistent ? "degraded" : "ok",
        records: normalized.records,
        stats: normalized.stats,
        origin,
        ...(inconsistent
          ? {
              error: {
                code: "invalid_payload",
                message:
                  `${source} 分时段拆解出的请求数（${decomposedTotal}，分片汇总 ${shardTotal}）` +
                  `与概览模板总请求数（${overviewTotal}）不一致，疑似命中源侧 200 行静默截断；` +
                  `已按可取回的分时段数据展示，趋势与准确率可能存在缺口`,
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
          : /未找到|不能为空|未找到 Markdown 表格|❌/.test(message)
            ? "invalid_payload"
            : "network_error";

      return { ok: false, error: { code, message, source, cause } };
    }
  }

  /**
   * 裸 SQL 主路径：按日聚合一次取回整个窗口。
   *
   * 为什么它是主路径而不是备选：模板路径要发 1 + ⌈天数/7⌉ 次调用
   * （30 天窗口 = 6 次，实测约 2.5s），且受 200 行静默截断约束；
   * 裸 SQL 一次 `GROUP BY 日期` 只回"天数"行，实测 27ms，
   * 窗口可以放到 31 天而不触碰任何截断阈值。
   *
   * 返回 `fallback` 而非抛错：换路径是正常控制流，不是故障。
   * 唯一例外是"窗口内确实零行"，用 EMPTY_RESULT_PREFIX 标记，
   * 让 fetch() 短路成 empty_result（模板读同一张表，重查只会得出同样结论）。
   */
  private async fetchViaBareSql(ctx: BareSqlContext): Promise<BareSqlAttempt> {
    const { query, mapping, supplierId, source } = ctx;
    const { window } = query;

    try {
      // 窗口超过单日上限时分片并发：每片仍是"按日聚合"，行数 = 天数，
      // 因此分片只为压慢查询，不为躲截断（裸 SQL 不受 200 行限制）。
      const span = windowDays({
        ...window,
        granularity: "day",
        preset: "custom",
      });
      const ranges =
        span > ctx.maxBareWindowDays
          ? buildShardRanges(window, ctx.maxBareWindowDays)
          : [{ start: window.start, end: window.end }];

      if (ranges.length === 0) {
        return {
          kind: "fallback",
          reason: `${source} 裸 SQL 无法为窗口 ${window.start}~${window.end} 生成分片`,
        };
      }

      const runRange = async (range: {
        start: ISODate;
        end: ISODate;
      }): Promise<{ table: DailyAggregateTable; receivedAt: string }> => {
        const sql = buildDailyAggregateSql(supplierId, range.start, range.end);
        if (sql === null) {
          throw new Error(
            `裸 SQL 参数校验失败（supplierId=${supplierId}, ${range.start}~${range.end}）`,
          );
        }

        const payload = await callMcpTool(
          {
            // 换 tool 不换 sourceId：溯源附录与口径版本检测仍按 sql_rate_accuracy 采信
            tool: SQL_BARE_DESCRIPTOR,
            query,
            timeoutMs: ctx.bareTimeoutMs,
            retries: ctx.retries,
            params: {
              ...(query.extraFilters ?? {}),
              sql,
              // chart:"none" 关闭网关图表渲染，只回表格文本
              chart: "none",
            },
          },
          {
            endpoint: this.options.endpoint,
            transport: this.options.transport,
          },
        );

        const parsed = parseDailyAggregateRows(payload.raw);
        if (!parsed.ok) throw new Error(parsed.error.message);

        return { table: parsed.value, receivedAt: payload.receivedAt };
      };

      const results = await mapWithConcurrency(
        ranges,
        ctx.concurrency,
        runRange,
      );

      const buckets: BucketMap = new Map();
      let lastReceivedAt = results[0].receivedAt;
      let truncated = false;
      let sawDateColumn = false;

      for (const result of results) {
        if (result.receivedAt > lastReceivedAt) {
          lastReceivedAt = result.receivedAt;
        }

        const { table } = result;
        if (table.hasDateColumn) sawDateColumn = true;

        // 源声明的行数多于实际解析行数 ⇒ 疑似截断。裸 SQL 按日聚合理论上
        // 不会触达阈值，但源侧阈值可能下调，所以仍然自证一次。
        if (
          table.declaredRowCount !== null &&
          table.declaredRowCount > table.rows.length
        ) {
          truncated = true;
        }

        for (const row of table.rows) {
          accumulateBucket(buckets, row.date, row);
        }
      }

      if (buckets.size === 0) {
        // 没有日期列的零行 = 契约漂移（源改了列名或返回了别的表），
        // 必须回退模板路径，否则会把"解析不到"静默呈现成"供应商没流量"。
        if (!sawDateColumn) {
          return {
            kind: "fallback",
            reason:
              `${source} 裸 SQL 返回的表格里没有日期列` +
              `（期望 ${DAILY_COL.date.join(" / ")}），疑似源侧契约漂移`,
          };
        }

        return {
          kind: "fallback",
          reason: `${EMPTY_RESULT_PREFIX}窗口 ${window.start}~${window.end} 内该供应商没有任何验价回源请求记录`,
        };
      }

      const { inputs, bucketTotal, decomposedTotal } =
        buildWeightedInputs(buckets);

      if (inputs.length === 0) {
        return {
          kind: "fallback",
          reason: `${source} 裸 SQL 解析出的 ${bucketTotal} 条请求无法拆解为准确/不准计数`,
        };
      }

      const origin = createRealOrigin(source, lastReceivedAt);

      const normalized = normalizeRecords(inputs, {
        mapping,
        supplierCode: query.supplierCode,
        timezone: window.timezone ?? "Asia/Shanghai",
        origin,
        windowStart: window.start,
        windowEnd: window.end,
      });

      // 自洽校验：拆解出的"准确 + 不准"必须等于各桶总请求数。
      // 不一致意味着源只给了部分计数（例如只有 accurate 没有 problem 且 total 也对不上），
      // 判 degraded 并显式告警，绝不静默按残缺数据算准确率。
      const inconsistent = !truncated && decomposedTotal !== bucketTotal;
      const degraded = truncated || inconsistent;

      const result: SourceFetchResult = {
        tool: { ...SQL_BARE_DESCRIPTOR, available: true },
        status: degraded ? "degraded" : "ok",
        records: normalized.records,
        stats: normalized.stats,
        origin,
        ...(degraded
          ? {
              error: {
                code: "invalid_payload",
                message: truncated
                  ? `${source} 裸 SQL 返回的行数少于源声明的行数，疑似命中源侧行数截断；` +
                    `已按可取回的 ${buckets.size} 个日桶展示，趋势可能存在缺口`
                  : `${source} 裸 SQL 拆解出的请求数（${decomposedTotal}）` +
                    `与各桶总请求数（${bucketTotal}）不一致，疑似源侧计数缺列；` +
                    `已按可取回数据展示，准确率可能存在偏差`,
                source,
              } satisfies AdapterError,
            }
          : {}),
      };

      return { kind: "success", result };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return {
        kind: "fallback",
        reason: `${source} 裸 SQL 路径失败（${message}），回退到模板路径`,
      };
    }
  }
}
