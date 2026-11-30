import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AdapterError,
  AdapterErrorCode,
  AdapterRegistry,
  AdaptedDataset,
  ISODate,
  QueryOutcome,
  QueryStatus,
  SupplierMetricSnapshot,
  SupplierQuery,
  TimeWindow,
} from "@/types";
import {
  createAdapterRegistry,
  fetchAdaptedDataset,
  fetchDemoSupplierProfile,
  type RegistryOptions,
} from "@/adapters";
import { buildSnapshot } from "@/utils/snapshot";
import {
  createWindowFromPreset,
  ensureWindowTimezone,
  isValidWindow,
  previousWindow,
} from "@/utils/time";

/**
 * 取数状态层：`FilterBar 参数 → 适配器 → 确定性聚合 → 统一快照`。
 *
 * 分层约束（SPEC.md）：
 * 1. 组件不发请求、不做计算；一切取数与聚合都收敛在本 hook；
 * 2. `generatedAt` 由调用方注入（默认取查询发起时刻），保证同一入参可复现；
 * 3. 请求带自增序号，晚到的旧响应不得覆盖新响应（避免快速切换供应商时串数据）；
 * 4. 数据源全部失败且参与取数的源原因均为 empty_result 时，判定为"空结果"而非
 *    "错误"，UI 应渲染空状态；未接线的源（adapter_unavailable）只算降级信号，
 *    不影响空态判定；部分成功则降级为 partial，并把失败源显式列出。
 */

/** 取数结果 */
export interface SupplierMetricsState {
  status: QueryStatus;
  /** 成功/降级时的看板快照 */
  snapshot?: SupplierMetricSnapshot;
  /** 适配层错误，partial / error 时非空 */
  errors: AdapterError[];
  /** 本次查询实际命中的数据源 */
  sources: string[];
  /** 数据源可用但窗口内无记录 */
  isEmpty: boolean;
  /** 上一次成功执行的查询参数，用于报告复现 */
  executedQuery?: SupplierQuery;
  /** 原始适配结果，报告的数据溯源附录需要 */
  dataset?: AdaptedDataset;
  /** 环比对比期原始适配结果 */
  previousDataset?: AdaptedDataset;
}

const IDLE_STATE: SupplierMetricsState = {
  status: "idle",
  errors: [],
  sources: [],
  isEmpty: false,
};

/** 构造默认查询：窗口预设由 utils/time 生成，组件不得写死日期 */
export function createDefaultQuery(today: ISODate): SupplierQuery {
  return {
    supplierCode: "",
    window: createWindowFromPreset("last_30d", today),
    compareMode: "none",
  };
}

/** 查询入参校验，返回按字段归类的错误文案 */
export function validateQuery(
  query: SupplierQuery,
): Partial<Record<"supplierCode" | "window", string>> {
  const errors: Partial<Record<"supplierCode" | "window", string>> = {};

  if (!query.supplierCode.trim()) {
    errors.supplierCode = "请输入供应商编码";
  }

  if (!isValidWindow(query.window)) {
    errors.window = "时间窗口不合法：起始日期不得晚于结束日期";
  }

  return errors;
}

/**
 * 只表示"源没接上"的降级信号：不代表窗口内有没有数据，
 * 因此不参与业务空态判定（否则未接线 Qwen 源会把空结果显示成故障）。
 */
const DEGRADATION_ONLY_CODES: AdapterErrorCode[] = ["adapter_unavailable"];

/**
 * 判断是否为"窗口内无数据"这类业务空态（区别于真实故障）。
 *
 * 只看真正参与取数的源：全部为 empty_result 才算空态；
 * 出现 network_error / timeout 等硬故障时仍判为 error，不把故障粉饰成"没数据"。
 */
function isEmptyOutcome(errors: AdapterError[]): boolean {
  const meaningful = errors.filter(
    (error) => !DEGRADATION_ONLY_CODES.includes(error.code),
  );
  return (
    meaningful.length > 0 &&
    meaningful.every((error) => error.code === "empty_result")
  );
}

export interface LoadSnapshotInput {
  registry: AdapterRegistry;
  query: SupplierQuery;
  generatedAt: string;
  supplier?: SupplierMetricSnapshot["supplier"];
  /**
   * 供应商主档解析器（真实模式注入，见 adapters/fetchSsSupplierProfile）。
   *
   * 为什么需要它：真实模式下如果直接回落到 fetchDemoSupplierProfile，
   * 演示主档会凭空生成 tier / buyer 等业务属性，等于把演示数据混进真实报告。
   * 解析失败时用编码占位，绝不让整次查询失败。
   */
  resolveSupplier?: (
    supplierCode: string,
  ) => Promise<SupplierMetricSnapshot["supplier"]>;
}

/**
 * 纯取数 + 聚合（不含 React 状态），便于测试与复用。
 *
 * 开启环比时会并行拉取上一个等长周期的明细，
 * 由 utils/snapshot.buildSnapshot 统一算 comparison，本函数不做任何运算。
 */
export async function loadSupplierSnapshot(
  input: LoadSnapshotInput,
): Promise<SupplierMetricsState> {
  const { registry, query, generatedAt } = input;
  const comparePrevious = query.compareMode === "previous_period";

  const previousQuery: SupplierQuery | null = comparePrevious
    ? { ...query, window: ensureWindowTimezone(previousWindow(query.window)) }
    : null;

  const [dataset, previousDataset] = await Promise.all([
    fetchAdaptedDataset(registry, query),
    previousQuery
      ? fetchAdaptedDataset(registry, previousQuery)
      : Promise.resolve(null),
  ]);

  // 对比期失败不影响当前期展示：只记错误，不让整次查询失败
  const errors: AdapterError[] = dataset.sources
    .map((source) => source.error)
    .filter((error): error is AdapterError => Boolean(error));

  const previousErrors: AdapterError[] = previousDataset
    ? previousDataset.sources
        .map((source) => source.error)
        .filter((error): error is AdapterError => Boolean(error))
    : [];

  const okSources = dataset.sources.filter((s) => s.status !== "failed");

  // 只列真正命中的源：失败源已在 partial / error 横幅里显式呈现，
  // 混进"命中源"会让人误读为数据来自该源
  const sources = okSources.map(
    (source) => `${source.tool.sourceId}（${source.status}）`,
  );

  // 全部数据源都失败
  if (okSources.length === 0) {
    return {
      status: isEmptyOutcome(errors) ? "success" : "error",
      errors,
      sources,
      isEmpty: isEmptyOutcome(errors),
    };
  }

  const supplier =
    input.supplier ??
    (input.resolveSupplier
      ? await input.resolveSupplier(query.supplierCode)
      : fetchDemoSupplierProfile(query.supplierCode));

  const snapshot = buildSnapshot({
    query,
    dataset,
    supplier,
    generatedAt,
    ...(previousDataset ? { previousDataset } : {}),
  });

  const hasFailures = errors.length > 0 || previousErrors.length > 0;

  return {
    status: hasFailures ? "partial" : "success",
    snapshot,
    errors: [...errors, ...previousErrors],
    sources,
    isEmpty: dataset.records.length === 0,
    executedQuery: query,
    dataset,
    ...(previousDataset ? { previousDataset } : {}),
  };
}

export interface UseSupplierMetricsOptions {
  /** 查询锚点日（"今天"），由调用方注入以保证可复现 */
  today: ISODate;
  /**
   * 适配器注册表选项；缺省由环境变量 VITE_DEMO_MODE 决定。
   * 注册表在挂载时创建一次（选项里可能含不可序列化的 transport 回调）。
   */
  registryOptions?: RegistryOptions;
  /** 直接注入注册表（测试 / 多环境切换用），优先于 registryOptions */
  registry?: AdapterRegistry;
  /** 快照生成时间；缺省取每次查询发起时刻 */
  generatedAt?: string;
  /** 初始查询参数 */
  initialQuery?: Partial<SupplierQuery>;
  /**
   * 供应商主档解析器，由页面层按运行模式注入。
   * 真实模式接 ss_tool 主档查询；缺省走演示主档（演示模式下才是正确行为）。
   */
  resolveSupplier?: LoadSnapshotInput["resolveSupplier"];
}

export interface UseSupplierMetricsResult {
  /** 当前编辑中的查询参数（受控，供 FilterBar 使用） */
  query: SupplierQuery;
  setQuery: (
    updater: SupplierQuery | ((prev: SupplierQuery) => SupplierQuery),
  ) => void;
  /** 按预设重建时间窗口 */
  setPreset: (preset: TimeWindow["preset"], today?: ISODate) => void;
  /** 触发取数 */
  run: (override?: SupplierQuery) => void;
  state: SupplierMetricsState;
  validationErrors: Partial<Record<"supplierCode" | "window", string>>;
  /** 注册表实例（报告溯源附录需要数据源明细） */
  registry: AdapterRegistry;
}

/** 看板取数 hook */
export function useSupplierMetrics(
  options: UseSupplierMetricsOptions,
): UseSupplierMetricsResult {
  const { today, registryOptions, generatedAt, initialQuery, resolveSupplier } =
    options;

  // 注册表只创建一次：RegistryOptions 里可能含 transport 回调，无法序列化比较
  const [fallbackRegistry] = useState(() =>
    createAdapterRegistry(registryOptions ?? {}),
  );
  const registry = options.registry ?? fallbackRegistry;

  const [query, setQueryState] = useState<SupplierQuery>(() => ({
    ...createDefaultQuery(today),
    ...initialQuery,
    window: ensureWindowTimezone(
      initialQuery?.window ?? createWindowFromPreset("last_30d", today),
    ),
  }));

  const [state, setState] = useState<SupplierMetricsState>(IDLE_STATE);
  const [validationErrors, setValidationErrors] = useState<
    Partial<Record<"supplierCode" | "window", string>>
  >({});

  // 请求序号：只接受最新一次请求的结果
  const sequenceRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    (override?: SupplierQuery) => {
      const target = override ?? query;
      const errors = validateQuery(target);
      setValidationErrors(errors);

      if (Object.keys(errors).length > 0) {
        setState({ ...IDLE_STATE, status: "error", errors: [] });
        return;
      }

      const sequence = ++sequenceRef.current;
      setState((prev) => ({ ...prev, status: "loading" }));

      void loadSupplierSnapshot({
        registry,
        query: target,
        generatedAt: generatedAt ?? new Date().toISOString(),
        ...(resolveSupplier ? { resolveSupplier } : {}),
      })
        .then((result) => {
          if (!mountedRef.current || sequence !== sequenceRef.current) return;
          setState({ ...result, executedQuery: target });
        })
        .catch((cause: unknown) => {
          if (!mountedRef.current || sequence !== sequenceRef.current) return;
          setState({
            ...IDLE_STATE,
            status: "error",
            errors: [
              {
                code: "unknown",
                message: "取数失败，请检查数据源接线或稍后重试",
                cause,
              },
            ],
          });
        });
    },
    [generatedAt, query, registry, resolveSupplier],
  );

  const setQuery = useCallback(
    (updater: SupplierQuery | ((prev: SupplierQuery) => SupplierQuery)) => {
      setQueryState((prev) => {
        const next =
          typeof updater === "function"
            ? (updater as (p: SupplierQuery) => SupplierQuery)(prev)
            : updater;
        return { ...next, window: ensureWindowTimezone(next.window) };
      });
    },
    [],
  );

  const setPreset = useCallback(
    (preset: TimeWindow["preset"], presetToday?: ISODate) => {
      setQueryState((prev) => ({
        ...prev,
        window: createWindowFromPreset(preset, presetToday ?? today),
      }));
    },
    [today],
  );

  return { query, setQuery, setPreset, run, state, validationErrors, registry };
}

/** 把 QueryOutcome 结构化为页面可直接消费的状态（保留给非 hook 调用方） */
export function toQueryOutcome(
  query: SupplierQuery,
  state: SupplierMetricsState,
): QueryOutcome<SupplierMetricSnapshot> {
  return {
    status: state.status,
    query,
    ...(state.snapshot ? { data: state.snapshot } : {}),
    errors: state.errors,
    sources: state.sources,
    isEmpty: state.isEmpty,
  };
}
