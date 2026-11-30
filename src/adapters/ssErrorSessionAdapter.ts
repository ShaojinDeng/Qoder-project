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
import { enumerateBuckets } from "@/utils/time";
import { callMcpTool, MCP_NOT_WIRED } from "./mcpClient";
import { normalizeRecords } from "./normalize";
import { createRealOrigin } from "./demo";
import { findFieldMapping } from "./fieldMappings";
import {
  buildUniqueRefNo,
  deriveSsErrorCode,
  deriveSsErrorLabel,
  normalizeSsTimestamp,
  resolveSsSupplierId,
  unwrapSsEnvelope,
  type SsAdapterOptions,
} from "./ssAdapter";

/**
 * ss_tool 真实适配器（平铺明细源）。
 *
 * 对接工具：`GetErrorSession`（验价不准会话明细，平铺分页，非聚合树）。
 *
 * 为什么用它替代 GetRateAccuracyStatisticsAsync（2026-11 实测结论）：
 * 1. 聚合树的叶子行 617/617 都带 `issueDataSupplier:true, issueData:true`，
 *    deriveSsIssueSide 对每一条都返回 PENDING，归属结构完全不可用；
 * 2. GetErrorSession 是平铺明细，`data.data.total` 为**权威事件总数**，
 *    可直接作为量级口径，无需数叶子；
 * 3. 行内自带 `supplierName`，可顺带解析真实供应商名称。
 *
 * 归属口径（重要，写进 metricDefinition caveats）：
 * - `IssueData` 入参**不构成**供应商侧/渠道侧的互斥划分：带关键词过滤时
 *   false/true/缺省返回完全相同的 total（2855），无过滤时 true(22011) 是
 *   false(22470) 的子集而非补集；
 * - 以 GetIssueReasonAnalysisAsync 为基准抽样 90 个 session，issueSide 全部为
 *   Supplier。故本源事件归属恒判为 SUPPLIER，pending_investigation_share
 *   结构性为 0%（不代表已完成人工归因）。
 *
 * 抽样与加权（源数据量远超可拉取上限：单日 2.2 万、30 日 52 万行）：
 * - 明细页按 `logTime` 倒序返回，只取前 N 页会造成严重的时间偏置，
 *   因此按**趋势桶**分层：每个桶单独查权威 total，并在桶内均匀取页；
 * - 每条记录写入 `weight = 桶权威总数 / 该桶实际取回行数`，
 *   于是「桶内权重和 = 桶权威总数」，趋势序列与总量都是**精确值**而非抽样估计，
 *   错误分类占比则是时间均匀覆盖下的无偏估计；
 * - 权重只是"样本 → 总体"的口径校准，属适配层职责；求和仍在 utils/aggregate。
 *
 * 源能力边界（保持安全降级）：
 * 无查价/验价/下单请求分母，也无任何耗时字段 ⇒ 准确率绝对值、转化率、
 * P95 一律维持 no_data（null，不用 0 兜底）。
 *
 * 分层约束（SPEC.md §6）：本文件只做取数、清洗与口径对齐，不做聚合计算；
 * 网络调用只经由 mcpClient.callMcpTool；业务态一律返回 Result，不抛异常。
 */

/** 源标识：与 PRIMARY_SOURCES / createRealOrigin 保持一致 */
export const SS_ERROR_SESSION_SOURCE = "ss_tool/GetErrorSession";

/** 每页行数（实测 200 可用，但单页约 670KB，取 50 以控制传输量） */
export const SS_DEFAULT_PAGE_SIZE = 50;

/** 目标抽样行数：据此反推每层取几页，使请求数与样本量都不随窗口无限膨胀 */
export const SS_TARGET_SAMPLE_ROWS = 1500;

/** 单层最多取几页（防止窄窗口时请求数失控） */
export const SS_MAX_PAGES_PER_STRATUM = 6;

/** 分层上限：超过则把相邻桶合并为组，控制请求数 */
export const SS_MAX_STRATA = 62;

/** 并发上限：实测 6~8 路并发稳定，串行慢 5 倍以上 */
export const SS_MAX_CONCURRENCY = 6;

export const SS_ERROR_SESSION_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "ss_error_session",
  server: "ss_tool",
  tool: "GetErrorSession",
  description:
    "验价不准会话明细（平铺分页 + 分层抽样加权），提供不准事件量级、趋势与原因分布；无请求分母与耗时字段",
  domains: ["quality", "service", "risk"],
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

/** 一层的取样计划：桶的日期区间 + 需要拉取的页码 */
interface StratumPlan {
  key: string;
  start: ISODate;
  end: ISODate;
}

export interface SsErrorSessionAdapterOptions extends SsAdapterOptions {
  /** 每页行数，源上限 200 */
  pageSize?: number;
  /** 单层最多取几页 */
  maxPagesPerStratum?: number;
  /** 目标抽样总行数 */
  targetSampleRows?: number;
  /** 分层数上限 */
  maxStrata?: number;
  /** 并发上限 */
  concurrency?: number;
}

/**
 * 有并发上限的 map。
 * 顺序无关（结果按输入下标写回），但输出数组顺序与输入一致 ⇒ 确定性。
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    },
  );

  await Promise.all(runners);
  return results;
}

/**
 * 把窗口切成取样层。
 *
 * 直接复用趋势桶（utils/time.enumerateBuckets）作为分层单位，这样
 * 「每层一个权威 total」刚好等于图表每个桶的高度，趋势序列无需插值即精确。
 * 桶数超过上限时把相邻桶合并为组（长窗口按日粒度时才会触发）。
 */
export function buildStrataPlans(
  window: SupplierQuery["window"],
  maxStrata: number = SS_MAX_STRATA,
): StratumPlan[] {
  const buckets = enumerateBuckets(window);
  if (buckets.length === 0) return [];

  // 桶数在上限内：一桶一层
  if (buckets.length <= maxStrata) {
    return buckets.map((bucket, index) => ({
      key: bucket.start,
      start: bucket.start,
      end: stratumEnd(buckets, index, window.end),
    }));
  }

  // 超限：均分为 maxStrata 个连续组
  const groupSize = Math.ceil(buckets.length / maxStrata);
  const plans: StratumPlan[] = [];

  for (let i = 0; i < buckets.length; i += groupSize) {
    const group = buckets.slice(i, i + groupSize);
    const first = group[0];
    const lastIndex = i + group.length - 1;
    plans.push({
      key: first.start,
      start: first.start,
      end: stratumEnd(buckets, lastIndex, window.end),
    });
  }

  return plans;
}

/**
 * 第 index 层的结束日：下一个桶起始日的前一天（闭区间端点），最后一层用窗口结束日。
 * 相邻层首尾相接且不重叠，各层权威 total 相加才等于窗口总数（趋势序列精确的前提）。
 */
function stratumEnd(
  buckets: { start: ISODate }[],
  index: number,
  fallback: ISODate,
): ISODate {
  const next = buckets[index + 1];
  if (!next) return fallback;
  const ms = Date.parse(`${next.start}T00:00:00Z`) - 86_400_000;
  return Number.isFinite(ms)
    ? new Date(ms).toISOString().slice(0, 10)
    : fallback;
}

/** 在 [1, totalPages] 内均匀取 pageCount 个页码（含首尾），升序去重 */
export function pickSpreadPages(
  totalPages: number,
  pageCount: number,
): number[] {
  if (totalPages <= 0 || pageCount <= 0) return [];
  if (pageCount >= totalPages) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const pages = new Set<number>();
  for (let i = 0; i < pageCount; i += 1) {
    const ratio = pageCount === 1 ? 0 : i / (pageCount - 1);
    const page = Math.round(1 + ratio * (totalPages - 1));
    pages.add(Math.max(1, Math.min(totalPages, page)));
  }
  return [...pages].sort((a, b) => a - b);
}

/** 读取行内 sessionId（实测小写，兼容文档口径的大写 D） */
function readSessionId(row: UnknownRecord): string | undefined {
  for (const key of ["sessionId", "sessionID"] as const) {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * 平铺行 → 归一化输入行。
 * 与树源共用错误码推导（两者的 issueDescSupplier / issueDesc 文本同构），
 * 差异只在：归属恒为 SUPPLIER（见文件头实测依据），权重由调用方按层写入。
 */
export function toErrorSessionInput(
  row: UnknownRecord,
  index: number,
  weight: number,
): UnknownRecord | null {
  const sessionId = readSessionId(row);
  if (!sessionId) return null;

  const occurredAt = normalizeSsTimestamp(row.logTime);
  if (!occurredAt) return null;

  const code = deriveSsErrorCode(row);

  return {
    ...row,
    ssLogTime: occurredAt,
    ssEventRef: buildUniqueRefNo(sessionId, index),
    // 实测依据：本源仅收录供应商侧不准事件（见文件头）
    ssIssueSide: "SUPPLIER",
    ssErrorCode: code,
    ssErrorLabel: deriveSsErrorLabel(row, code),
    ssStage: "PRICE_VERIFY",
    ssEventWeight: weight,
  };
}

/** ss_tool 验价不准明细适配器（真实模式下的首选不准事件源） */
export class SsErrorSessionAdapter implements SupplierDataAdapter {
  readonly descriptor: McpToolDescriptor = SS_ERROR_SESSION_DESCRIPTOR;

  constructor(private readonly options: SsErrorSessionAdapterOptions = {}) {}

  async probe(): Promise<boolean> {
    return Boolean(this.options.transport);
  }

  async fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>> {
    const source = SS_ERROR_SESSION_SOURCE;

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
        message: `${source} 无法把供应商编码 "${query.supplierCode}" 解析为 ss_tool SupplierId（需纯数字编码或显式映射）`,
        source,
      };
      return { ok: false, error };
    }

    const mapping = findFieldMapping("ss_error_session", "failure_event");
    if (!mapping) {
      const error: AdapterError = {
        code: "schema_mismatch",
        message: `${source} 缺少字段映射，无法完成口径对齐`,
        source,
      };
      return { ok: false, error };
    }

    const pageSize = this.options.pageSize ?? SS_DEFAULT_PAGE_SIZE;
    const maxPagesPerStratum =
      this.options.maxPagesPerStratum ?? SS_MAX_PAGES_PER_STRATUM;
    const targetSampleRows =
      this.options.targetSampleRows ?? SS_TARGET_SAMPLE_ROWS;
    const maxStrata = this.options.maxStrata ?? SS_MAX_STRATA;
    const concurrency = this.options.concurrency ?? SS_MAX_CONCURRENCY;
    const timeoutMs = this.options.timeoutMs ?? 20000;
    const retries = this.options.retries ?? 1;

    const plans = buildStrataPlans(query.window, maxStrata);
    if (plans.length === 0) {
      const error: AdapterError = {
        code: "invalid_payload",
        message: `${source} 时间窗口无法切分为取样层`,
        source,
      };
      return { ok: false, error };
    }

    try {
      const callPage = async (
        plan: StratumPlan,
        pageIndex: number,
      ): Promise<{
        total: number;
        rows: UnknownRecord[];
        receivedAt: string;
      }> => {
        const payload = await callMcpTool(
          {
            tool: this.descriptor,
            query,
            timeoutMs,
            retries,
            params: {
              ...(query.extraFilters ?? {}),
              // 注意：本工具的入参是 SupplierId（小写 d），与树源的 SupplierID 不同
              SupplierId: supplierId,
              BeginTime: `${plan.start} 00:00:00`,
              EndTime: `${plan.end} 23:59:59`,
              PageIndex: pageIndex,
              PageSize: pageSize,
            },
          },
          {
            endpoint: this.options.endpoint,
            transport: this.options.transport,
          },
        );

        const envelope = unwrapSsEnvelope(payload.raw, source);
        if (!envelope.ok) throw new Error(envelope.error.message);

        return {
          total: envelope.value.total,
          rows: envelope.value.rows,
          receivedAt: payload.receivedAt,
        };
      };

      // 第一轮：每层取第 1 页，同时拿到该层权威 total
      const firstPages = await mapWithConcurrency(plans, concurrency, (plan) =>
        callPage(plan, 1),
      );

      const strataTotal = firstPages.reduce((acc, p) => acc + p.total, 0);
      const firstReceivedAt = firstPages
        .map((p) => p.receivedAt)
        .sort()
        .at(-1);

      if (strataTotal === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内没有验价不准事件记录`,
          source,
        };
        return { ok: false, error };
      }

      // 第二轮：按各层权威 total 补齐均匀分布的后续页
      const pagesPerStratum = Math.max(
        1,
        Math.min(
          maxPagesPerStratum,
          Math.ceil(targetSampleRows / (plans.length * pageSize)),
        ),
      );

      const extraPlans: {
        planIndex: number;
        plan: StratumPlan;
        page: number;
      }[] = [];

      firstPages.forEach((first, planIndex) => {
        const totalPages = Math.max(1, Math.ceil(first.total / pageSize));
        const spread = pickSpreadPages(totalPages, pagesPerStratum);
        for (const page of spread) {
          // 第 1 页已取过，避免重复计入样本
          if (page !== 1) {
            extraPlans.push({ planIndex, plan: plans[planIndex], page });
          }
        }
      });

      const extraPages = await mapWithConcurrency(
        extraPlans,
        concurrency,
        (item) => callPage(item.plan, item.page),
      );

      // 按层归集样本行（顺序：层序 → 层内页序 → 行序，保证确定性）
      const rowsByStratum = firstPages.map((first) => [...first.rows]);
      extraPages.forEach((result, index) => {
        const { planIndex } = extraPlans[index];
        rowsByStratum[planIndex].push(...result.rows);
      });

      const inputs: UnknownRecord[] = [];

      rowsByStratum.forEach((rows, planIndex) => {
        const stratumTotal = firstPages[planIndex].total;
        if (rows.length === 0 || stratumTotal === 0) return;

        // 权重 = 层权威总数 / 层内取回行数 ⇒ 层内权重和恒等于权威总数
        const weight = stratumTotal / rows.length;

        rows.forEach((row, rowIndex) => {
          const input = toErrorSessionInput(
            row,
            planIndex * 1_000_000 + rowIndex,
            weight,
          );
          if (input) inputs.push(input);
        });
      });

      if (inputs.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${source} 窗口内没有可解析的验价不准事件记录`,
          source,
        };
        return { ok: false, error };
      }

      const origin = createRealOrigin(
        source,
        firstReceivedAt ?? new Date().toISOString(),
      );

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
          : /不是对象信封|业务失败/.test(message)
            ? "invalid_payload"
            : "network_error";

      return { ok: false, error: { code, message, source, cause } };
    }
  }
}
