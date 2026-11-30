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
  readDateTimeCell,
  readNumericCell,
} from "./markdownTable";
import { resolveSsSupplierId, SS_DEFAULT_UTC_OFFSET } from "./ssAdapter";
import { buildStrataPlans, mapWithConcurrency } from "./ssErrorSessionAdapter";

/**
 * sql_query 真实适配器（SelectDB rateaccuracy 模板）。
 *
 * 对接工具：`template_rate_accuracy`，按 `template_id` 选择模板：
 *   - 模板 4「供应商准确率概览」：整窗口一行汇总
 *     `| SupplierID | 总请求数 | 准确数 | 问题数 | 准确率% | 独立Session数 | 涉及机构号数 |`
 *   - 模板 8「按小时趋势」：每小时一行
 *     `| 时间段 | 总请求数 | 准确数 | 问题数 | 准确率% |`
 *
 * 为什么需要它（2026-11 实测）：ss_tool 的 GetErrorSession 只有"不准事件"分子，
 * 没有请求分母，导致报价准确率与查价量级无法计算。本源补上分母，
 * 是 `search_request_count` / `search_accuracy_rate` 的权威源。
 *
 * 三个必须兜住的源特性：
 * 1. 网关把结果渲染成 **Markdown 表格文本**（不是 JSON），
 *    transport 必须用 `contentMode: "text"`，解析交给 markdownTable；
 * 2. 网关对 `notifications/initialized` 返回 404，
 *    transport 必须 `skipInitializedNotification: true`；
 * 3. 结果在 **200 行处静默截断**（`共 N 条记录` 同样报 200，无法自证），
 *    因此模板 8 必须按 ≤7 天分片（7×24=168 行 < 200），
 *    并用「Σ分片总请求数 == 模板 4 整窗口总请求数」做交叉校验，
 *    不一致即判 degraded 并显式告警，绝不静默少算。
 *
 * 记录构造（让既有的"按权重求和"聚合口径直接复用）：
 * 源的一行是**聚合计数**而非逐条明细。适配器把每个时间桶拆成两条记录：
 *   准确（weight = 准确数，accurate = Y）与不准（weight = 问题数，accurate = N）。
 * 于是 Σweight = 总请求数，加权占比 = 准确率%，可与源侧 `准确率%` 交叉校验。
 * 计数为 0 的一侧**不产出记录**（避免 weight=0 被归一化器丢弃后产生噪声清洗日志）。
 *
 * 口径边界：本源没有耗时、有房、验价、下单字段 ⇒ P95、验价一致率、
 * 下单成功率等指标继续走 no_data 安全降级（null，不用 0 兜底）。
 *
 * 分层约束（SPEC.md §6）：本文件只做取数、解析与口径对齐，不做比率计算；
 * 网络调用只经由 mcpClient.callMcpTool；业务态一律返回 Result，不抛异常。
 */

/** 源标识：与 PRIMARY_SOURCES / createRealOrigin 保持一致 */
export const SQL_RATE_ACCURACY_SOURCE = "sql_query/template_rate_accuracy";

/** 模板 ID：供应商准确率概览（整窗口一行汇总） */
export const SQL_TEMPLATE_OVERVIEW = 4;

/** 模板 ID：按小时趋势 */
export const SQL_TEMPLATE_HOURLY = 8;

/**
 * 模板 8 单次调用的最大天数。
 * 源在 200 行处静默截断，按小时一行 ⇒ 7 天 = 168 行是唯一安全的上界。
 */
export const SQL_MAX_SHARD_DAYS = 7;

/** 分片并发上限（实测网关稳定，串行慢 3 倍以上） */
export const SQL_MAX_CONCURRENCY = 4;

/** 源列名 → 内部语义。按名字取列，绝不假设列顺序 */
const COL = {
  bucket: ["时间段", "统计时间", "时间"],
  total: ["总请求数", "请求总数", "总数"],
  accurate: ["准确数", "准确请求数"],
  problem: ["问题数", "不准数"],
} as const satisfies Record<string, readonly string[]>;

export const SQL_RATE_ACCURACY_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "sql_rate_accuracy",
  server: "sql_query",
  tool: "template_rate_accuracy",
  description:
    "SelectDB 准确率模板（概览 + 按小时趋势），提供验价回源样本的请求分母、准确/不准计数与分时段趋势；无耗时、验价与下单字段",
  domains: ["quality", "conversion"],
  providesMetrics: ["search_request_count", "search_accuracy_rate"],
  producesKinds: ["search_request"],
  schemaVersion: METRIC_SCHEMA_VERSION,
  available: false,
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
    shards.push({ start, end: endCandidate > window.end ? window.end : endCandidate });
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

/** sql_query 准确率模板适配器（查价量级与报价准确率的权威分母源） */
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
    const { window } = query;

    try {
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

      /** 桶日期 → 累计计数 */
      const buckets = new Map<
        ISODate,
        { total: number; accurate: number; problem: number }
      >();

      const accumulate = (
        date: ISODate,
        row: RowCounts,
      ): void => {
        const entry = buckets.get(date) ?? {
          total: 0,
          accurate: 0,
          problem: 0,
        };
        entry.total += row.total ?? 0;
        entry.accurate += row.accurate ?? 0;
        entry.problem += row.problem ?? 0;
        buckets.set(date, entry);
      };

      let lastReceivedAt = overview.receivedAt;

      if (perDay) {
        const shards = buildShardRanges(window, maxShardDays);
        const results = await mapWithConcurrency(shards, concurrency, (shard) =>
          callTemplate(SQL_TEMPLATE_HOURLY, shard.start, shard.end),
        );

        for (const result of results) {
          if (result.receivedAt > lastReceivedAt) lastReceivedAt = result.receivedAt;
          for (const row of result.rows) {
            if (row.bucketAt === null) continue;
            accumulate(datePartOf(row.bucketAt), row);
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
          if (result.receivedAt > lastReceivedAt) lastReceivedAt = result.receivedAt;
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
          if (merged.total !== null) accumulate(plans[index].start, merged);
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

      // 每个桶拆成"准确 / 不准"两条加权记录，Σweight 恒等于该桶总请求数
      // 注意：某桶总请求数为 0 时两侧计数都是 0，不会产出记录，
      // 该桶在趋势图上呈现为断点（null）而不是 0——与"准确率无定义"一致。
      const inputs: UnknownRecord[] = [];
      const orderedDates = [...buckets.keys()].sort();
      /** 分片汇总口径的总请求数，用于交叉校验 */
      let shardTotal = 0;
      /** 成功拆解为"准确 + 不准"的请求数，用于交叉校验 */
      let decomposedTotal = 0;

      for (const date of orderedDates) {
        const entry = buckets.get(date);
        if (!entry) continue;
        shardTotal += entry.total;

        const bucketAt = `${date}T00:00:00${SS_DEFAULT_UTC_OFFSET}`;

        // 计数缺失时优先用「总数 - 另一侧」补全，仍缺则该侧不产出记录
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
}
