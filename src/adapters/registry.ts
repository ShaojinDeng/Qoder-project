import type {
  AdaptedDataset,
  AdapterRegistry,
  McpSourceId,
  MetricDomain,
  NormalizedRecord,
  NormalizedRecordKind,
  SupplierDataAdapter,
  SupplierQuery,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";
import { mergeOrigins } from "./demo";
import { MockSupplierAdapter, MOCK_TOOL_DESCRIPTOR } from "./mockAdapter";
import {
  QwenHotelOrderAdapter,
  QwenHotelSearchAdapter,
  QWEN_HOTEL_ORDER_DESCRIPTOR,
  QWEN_HOTEL_SEARCH_DESCRIPTOR,
  type QwenAdapterOptions,
} from "./qwenAdapter";
import {
  SsRateAccuracyAdapter,
  SS_RATE_ACCURACY_DESCRIPTOR,
  SS_RATE_ACCURACY_SOURCE,
  type SsAdapterOptions,
} from "./ssAdapter";
import {
  SsErrorSessionAdapter,
  SS_ERROR_SESSION_DESCRIPTOR,
  SS_ERROR_SESSION_SOURCE,
  type SsErrorSessionAdapterOptions,
} from "./ssErrorSessionAdapter";
import {
  SqlRateAccuracyAdapter,
  SQL_RATE_ACCURACY_DESCRIPTOR,
  SQL_RATE_ACCURACY_SOURCE,
  type SqlRateAccuracyAdapterOptions,
} from "./sqlRateAccuracyAdapter";
import { groupByKind, detectConflicts } from "./normalize";

/**
 * 适配器注册表：按指标域把查询路由到对应数据源，并处理降级。
 *
 * 降级规则（必须在 UI 与报告中显式体现，不允许静默）：
 * 1. 真实源 probe() 失败或 fetch() 返回 adapter_unavailable → 回落到 mock_local；
 * 2. 回落后的整体 origin.provenance 变为 demo 或 mixed；
 * 3. 每个源的成败都记入 sources，报告的数据溯源附录据此生成。
 */

/** 域 → 首选数据源顺序（越靠前优先级越高） */
const DOMAIN_SOURCE_ORDER: Record<MetricDomain, McpSourceId[]> = {
  quality: [
    "qwen_hotel_search",
    "qwen_hotel_order",
    "sql_rate_accuracy",
    "ss_error_session",
    "ss_rate_accuracy",
    "backend_distribution_api",
    "mock_local",
  ],
  conversion: [
    "qwen_hotel_search",
    "qwen_hotel_order",
    "sql_rate_accuracy",
    "backend_distribution_api",
    "mock_local",
  ],
  performance: ["qwen_hotel_search", "backend_distribution_api", "mock_local"],
  service: [
    "ss_error_session",
    "ss_rate_accuracy",
    "backend_distribution_api",
    "mock_local",
  ],
  risk: [
    "ss_error_session",
    "ss_rate_accuracy",
    "backend_distribution_api",
    "mock_local",
  ],
};

/** 冲突采信时的主源顺序 */
export const PRIMARY_SOURCES: string[] = [
  "qwen/hotel_search.query",
  "qwen/hotel_order.query",
  SQL_RATE_ACCURACY_SOURCE,
  SS_ERROR_SESSION_SOURCE,
  SS_RATE_ACCURACY_SOURCE,
  "api:backend/distribution",
];

export interface RegistryOptions {
  /** 强制演示模式（VITE_DEMO_MODE === "true"） */
  demoMode?: boolean;
  /** Qwen MCP 接线配置 */
  qwen?: QwenAdapterOptions;
  /** ss_tool 接线配置；提供时才实例化真实适配器（opt-in，避免未接线源污染降级横幅） */
  ss?: SsAdapterOptions;
  /**
   * ss_tool 平铺明细源（GetErrorSession）接线配置。
   *
   * 与 `ss`（聚合树源）互斥：两者都产出 `failure_event`，同时注册会重复计数。
   * 提供本项时优先采用它（明细 + 权威 total + 分层加权，量级口径更可靠），
   * 此时聚合树适配器不会被实例化。
   */
  ssErrorSession?: SsErrorSessionAdapterOptions;
  /**
   * sql_query 准确率模板源接线配置。
   *
   * 与 ss_error_session **互补而非互斥**：本源提供请求分母与准确/不准计数
   * （`search_request` 记录），ss 明细源提供不准事件的原因与归属
   * （`failure_event` 记录），两者 kind 不同，不会重复计数。
   */
  sqlRateAccuracy?: SqlRateAccuracyAdapterOptions;
  /**
   * 非演示模式下是否保留 mock_local 兜底，默认 true（保持既有降级行为）。
   * 接真实源联调时应显式置 false，否则演示数据会与真实数据混合，
   * mergeOrigins 将把整体 provenance 判为 mixed。
   */
  mockFallback?: boolean;
  /** 额外注入的适配器（测试用） */
  extra?: SupplierDataAdapter[];
}

/** 创建注册表实例 */
export function createAdapterRegistry(
  options: RegistryOptions = {},
): AdapterRegistry {
  const demoMode =
    options.demoMode ??
    (import.meta.env.VITE_DEMO_MODE ?? "").toLowerCase() === "true";

  const includeMockFallback = options.mockFallback ?? true;

  // 明细源优先：与树源互斥，避免同一批不准事件被两个源各计一次
  const ssAdapters: SupplierDataAdapter[] = options.ssErrorSession
    ? [new SsErrorSessionAdapter(options.ssErrorSession)]
    : options.ss
      ? [new SsRateAccuracyAdapter(options.ss)]
      : [];

  // 准确率分母源：仅在显式提供配置时实例化（opt-in，未接线源不污染降级横幅）
  const sqlAdapters: SupplierDataAdapter[] = options.sqlRateAccuracy
    ? [new SqlRateAccuracyAdapter(options.sqlRateAccuracy)]
    : [];

  const adapters: SupplierDataAdapter[] = demoMode
    ? [new MockSupplierAdapter()]
    : [
        new QwenHotelSearchAdapter(options.qwen ?? {}),
        new QwenHotelOrderAdapter(options.qwen ?? {}),
        ...ssAdapters,
        ...sqlAdapters,
        ...(includeMockFallback ? [new MockSupplierAdapter()] : []),
        ...(options.extra ?? []),
      ];

  const resolve = (domains: MetricDomain[]): SupplierDataAdapter[] => {
    const wanted = new Set<McpSourceId>();
    for (const domain of domains) {
      for (const sourceId of DOMAIN_SOURCE_ORDER[domain] ?? []) {
        wanted.add(sourceId);
      }
    }

    const selected = adapters.filter((adapter) =>
      wanted.has(adapter.descriptor.sourceId),
    );

    // 无可命中源时保底一个 mock 适配器（若已注册）
    if (selected.length === 0) {
      const mock = adapters.find((a) => a.descriptor.sourceId === "mock_local");
      return mock ? [mock] : [];
    }

    return selected;
  };

  return { adapters, resolve, demoMode };
}

/** 全部已登记的数据源描述（用于设置页展示接线状态） */
export function listToolDescriptors() {
  return [
    QWEN_HOTEL_SEARCH_DESCRIPTOR,
    QWEN_HOTEL_ORDER_DESCRIPTOR,
    SQL_RATE_ACCURACY_DESCRIPTOR,
    SS_ERROR_SESSION_DESCRIPTOR,
    SS_RATE_ACCURACY_DESCRIPTOR,
    MOCK_TOOL_DESCRIPTOR,
  ];
}

/**
 * 拉取并合并多源数据。
 * 这是组件/页面唯一需要调用的取数入口。
 */
export async function fetchAdaptedDataset(
  registry: AdapterRegistry,
  query: SupplierQuery,
): Promise<AdaptedDataset> {
  const domains =
    query.domains ?? (Object.keys(DOMAIN_SOURCE_ORDER) as MetricDomain[]);
  const adapters = registry.resolve(domains);

  const sources: AdaptedDataset["sources"] = [];
  const collected: NormalizedRecord[] = [];

  for (const adapter of adapters) {
    const available = await adapter.probe();

    if (!available) {
      sources.push({
        tool: { ...adapter.descriptor, available: false },
        status: "failed",
        records: [],
        stats: { received: 0, accepted: 0, rejected: 0, cleanups: 0 },
        origin: { provenance: "real", source: adapter.descriptor.sourceId },
        error: {
          code: "adapter_unavailable",
          message: `${adapter.descriptor.sourceId} 不可用，已跳过`,
          source: adapter.descriptor.sourceId,
        },
      });
      continue;
    }

    const outcome = await adapter.fetch(query);

    if (!outcome.ok) {
      sources.push({
        tool: adapter.descriptor,
        status: "failed",
        records: [],
        stats: { received: 0, accepted: 0, rejected: 0, cleanups: 0 },
        origin: { provenance: "real", source: adapter.descriptor.sourceId },
        error: outcome.error,
      });
      continue;
    }

    sources.push(outcome.value);
    collected.push(...outcome.value.records);
  }

  const { resolved, conflicts } = detectConflicts(collected, PRIMARY_SOURCES);

  const origin = mergeOrigins(sources.map((s) => s.origin));

  // 只有真正接通并返回成功的源，才有资格为其记录类型背书。
  // 未接线（probe=false）或取数失败的源一律不计入，
  // 这样"没有源能提供 search_request"会走 no_data 而不是显示 0。
  const coveredKinds = collectCoveredKinds(sources);

  return {
    records: resolved,
    byKind: groupByKind(resolved),
    sources,
    coveredKinds,
    origin: {
      ...origin,
      schemaVersion: origin.schemaVersion ?? METRIC_SCHEMA_VERSION,
    },
    conflicts,
  };
}

/** 汇总成功源声明的记录类型并集（保持稳定顺序） */
function collectCoveredKinds(
  sources: AdaptedDataset["sources"],
): NormalizedRecordKind[] {
  const KIND_ORDER: NormalizedRecordKind[] = [
    "search_request",
    "price_verify",
    "order_request",
    "failure_event",
    "cache_stat",
  ];

  const covered = new Set<NormalizedRecordKind>();
  for (const source of sources) {
    if (source.status === "failed") continue;
    for (const kind of source.tool.producesKinds ?? []) covered.add(kind);
  }

  return KIND_ORDER.filter((kind) => covered.has(kind));
}
