import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertTriangle,
  Database,
  FileText,
  Inbox,
  LayoutDashboard,
  Loader2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  AdapterError,
  HealthReportModel,
  ISODate,
  QueryStatus,
  SupplierProfile,
  TimeWindowPreset,
} from "@/types";
import { APP_NAME, APP_VERSION } from "@/constants/app";
import {
  createDefaultRegistryOptions,
  createSsSupplierDocumentOptions,
  fetchDemoSupplierProfile,
  fetchSsSupplierProfile,
  IS_DEMO_MODE,
  toFallbackSupplierProfile,
} from "@/adapters";
import { FilterBar } from "@/components/filter/FilterBar";
import { useSupplierMetrics } from "@/hooks/useSupplierMetrics";
import { buildReport } from "@/utils/report";
import { NO_DATA_TEXT, formatFailedSources } from "@/utils/format";
import { DashboardView } from "./DashboardView";
import { ReportView } from "./ReportView";

/**
 * 供应商指标看板与体检工具主页面。
 *
 * 分层约束（SPEC.md）：
 * 1. 取数与状态收敛在 useSupplierMetrics，本页只做编排；
 * 2. 报告模型在此处构建一次，看板视图与报告视图共用同一份，避免两处算两次；
 * 3. 空 / 加载 / 错误 / 降级 四态必须显式呈现，不允许静默或退化成 0。
 */

export interface DashboardPageProps {
  /** 查询锚点日（"今天"），由应用入口注入以保证可复现 */
  today: ISODate;
  /**
   * 演示模式开关；缺省由 VITE_DEMO_MODE 决定（默认关闭 = 真实源模式）。
   * 显式传入可覆盖环境变量，便于演示与测试。
   */
  demoMode?: boolean;
  /** 快照生成时间；缺省取查询发起时刻 */
  generatedAt?: string;
}

/** 视图模式：日常监控看板 vs 体检报告预览 */
type ViewMode = "dashboard" | "report";

const VIEW_TABS: {
  id: ViewMode;
  label: string;
  icon: LucideIcon;
}[] = [
  { id: "dashboard", label: "日常监控看板", icon: LayoutDashboard },
  { id: "report", label: "供应商体检报告", icon: FileText },
];

/** 供应商主档解析器类型（与 useSupplierMetrics 的注入点一致） */
type SupplierResolver = (supplierCode: string) => Promise<SupplierProfile>;

/**
 * 按运行模式构造供应商主档解析器。
 *
 * 真实模式查 ss_tool 主档，失败则用编码占位（绝不回落到演示主档，
 * 否则演示属性会混进真实报告）；演示模式沿用演示主档。
 * 两种模式都不会让整次取数失败。
 */
function createSupplierResolver(isDemo: boolean): SupplierResolver {
  if (isDemo) {
    return (supplierCode) =>
      Promise.resolve(fetchDemoSupplierProfile(supplierCode));
  }

  const documentOptions = createSsSupplierDocumentOptions();
  if (!documentOptions) {
    return (supplierCode) =>
      Promise.resolve(toFallbackSupplierProfile(supplierCode));
  }

  return async (supplierCode) => {
    const outcome = await fetchSsSupplierProfile(supplierCode, documentOptions);
    return outcome.ok ? outcome.value : toFallbackSupplierProfile(supplierCode);
  };
}

export function DashboardPage({
  today,
  demoMode,
  generatedAt,
}: DashboardPageProps) {
  // 真实模式：接 ss_tool 明细源且关闭 mock 兜底，避免演示数据混入；
  // 演示模式：整体走 mock_local，看板带 [演示数据] 标记。
  const isDemo = demoMode ?? IS_DEMO_MODE;

  const registryOptions = useMemo(() => {
    if (demoMode === undefined) return createDefaultRegistryOptions();
    return isDemo ? { demoMode: true } : createDefaultRegistryOptions();
  }, [demoMode, isDemo]);

  const resolveSupplier = useMemo(
    () => createSupplierResolver(isDemo),
    [isDemo],
  );

  const { query, setQuery, setPreset, run, state, validationErrors } =
    useSupplierMetrics({
      today,
      registryOptions,
      generatedAt,
      resolveSupplier,
    });

  const [submittedOnce, setSubmittedOnce] = useState(false);
  const [view, setView] = useState<ViewMode>("dashboard");

  const handleSubmit = useCallback(() => {
    setSubmittedOnce(true);
    run();
  }, [run]);

  const handlePresetChange = useCallback(
    (preset: TimeWindowPreset) => {
      setPreset(preset);
    },
    [setPreset],
  );

  const { snapshot } = state;

  // 报告模型只构建一次：看板视图的诊断摘要与报告视图共用同一份
  const report = useMemo<HealthReportModel | null>(() => {
    if (!snapshot || !state.executedQuery) return null;
    return buildReport({
      snapshot,
      query: state.executedQuery,
      dataset: state.dataset,
      generatedAt: snapshot.generatedAt,
    });
  }, [snapshot, state.executedQuery, state.dataset]);

  const hasResult = Boolean(snapshot && report) && !state.isEmpty;

  return (
    <div className="min-h-screen">
      <header className="no-print border-b-2 border-brand-500 bg-navy-900">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-1 px-6 py-3">
          {/* 品牌标识：品红色块取自官网 logo 主色 */}
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-control bg-brand-500 text-sm font-bold text-white"
          >
            D
          </span>
          <h1 className="text-base font-semibold tracking-normal text-white">
            {APP_NAME}
          </h1>
          <span className="rounded-pill border border-white/25 px-2 py-0.5 font-mono text-[11px] leading-4 text-white/70">
            v{APP_VERSION}
          </span>
          <span className="ml-auto text-xs text-white/70">
            内部工具 · 锚点日 {today}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-4 px-6 py-5">
        <div className="no-print">
          <FilterBar
            query={query}
            today={today}
            onChange={setQuery}
            onSubmit={handleSubmit}
            onPresetChange={handlePresetChange}
            disabled={state.status === "loading"}
            errors={validationErrors}
          />
        </div>

        <div className="no-print">
          <StatusBanner
            status={state.status}
            isEmpty={state.isEmpty}
            errors={state.errors}
            sources={state.sources}
            submittedOnce={submittedOnce}
          />
        </div>

        {hasResult && snapshot && report ? (
          <>
            <div className="no-print">
              <ViewSwitcher view={view} onChange={setView} />
            </div>

            {view === "dashboard" ? (
              <DashboardView
                snapshot={snapshot}
                report={report}
                showComparison={query.compareMode === "previous_period"}
              />
            ) : (
              <ReportView snapshot={snapshot} report={report} />
            )}
          </>
        ) : null}

        {snapshot && state.isEmpty ? <EmptyResultState /> : null}
      </main>
    </div>
  );
}

/** 视图切换：分段控件，打印时隐藏 */
function ViewSwitcher({
  view,
  onChange,
}: {
  view: ViewMode;
  onChange: (mode: ViewMode) => void;
}) {
  return (
    <div
      className="inline-flex rounded-control border border-border bg-surface-muted p-0.5"
      role="tablist"
      aria-label="视图切换"
    >
      {VIEW_TABS.map((tab) => {
        const active = tab.id === view;

        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300 ${
              active
                ? "bg-surface text-action-700 shadow-sm"
                : "text-text-muted hover:text-text"
            }`}
          >
            <tab.icon className="size-3.5" aria-hidden="true" />
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** 空结果态：数据源可用但窗口内无记录，不按 0 呈现 */
function EmptyResultState() {
  return (
    <section className="rounded-card border border-dashed border-border-strong bg-surface px-6 py-14 text-center">
      <Inbox className="mx-auto size-8 text-text-subtle" aria-hidden="true" />
      <h2 className="mt-3 text-sm font-semibold text-text">
        统计窗口内没有可聚合的明细记录
      </h2>
      <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-text-muted">
        数据源本身可用，但该供应商在所选时间窗口内没有查价、验价或下单明细。
        指标一律以 {NO_DATA_TEXT} 呈现而不按 0 兜底，因此不生成体检报告。
        可尝试放宽时间窗口或更换供应商编码后重新查询。
      </p>
    </section>
  );
}

/** 状态条：加载 / 空 / 错误 / 降级 必须显式呈现，不允许静默 */
function StatusBanner({
  status,
  isEmpty,
  errors,
  sources,
  submittedOnce,
}: {
  status: QueryStatus;
  isEmpty: boolean;
  errors: AdapterError[];
  sources: string[];
  submittedOnce: boolean;
}) {
  if (status === "idle" && !submittedOnce) {
    return (
      <Banner tone="neutral" icon={Inbox}>
        请选择供应商与时间窗口后点击「查询」，以拉取指标并构建看板快照。
      </Banner>
    );
  }

  if (status === "loading") {
    return (
      <Banner tone="neutral" icon={Loader2} spin>
        正在拉取数据并执行确定性聚合…
      </Banner>
    );
  }

  if (status === "error") {
    return (
      <Banner tone="critical" icon={AlertTriangle}>
        取数失败：
        {errors.map((error) => error.message).join("；") || "未知错误"}
      </Banner>
    );
  }

  if (isEmpty) {
    return (
      <Banner tone="watch" icon={Inbox}>
        数据源可用，但统计窗口内没有可聚合的明细记录（空结果，不按 0 呈现）。
      </Banner>
    );
  }

  if (status === "partial") {
    return (
      <Banner tone="watch" icon={AlertTriangle}>
        部分数据源失败，已降级展示。失败源：
        {formatFailedSources(errors).join("，")}
        ；命中源：{sources.join("，") || NO_DATA_TEXT}
      </Banner>
    );
  }

  return (
    <Banner tone="healthy" icon={Database}>
      取数成功。命中数据源：{sources.join("，") || NO_DATA_TEXT}
    </Banner>
  );
}

const TONE_CLASSES: Record<string, string> = {
  neutral: "border-border bg-surface-muted text-text-muted",
  healthy: "border-status-healthy/40 bg-surface text-text",
  watch: "border-status-watch/50 bg-surface text-text",
  critical: "border-status-critical/50 bg-surface text-text",
};

function Banner({
  tone,
  icon: Icon,
  spin,
  children,
}: {
  tone: keyof typeof TONE_CLASSES;
  icon: LucideIcon;
  spin?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex items-start gap-2.5 rounded-card border px-4 py-3 text-sm ${TONE_CLASSES[tone]}`}
      role="status"
    >
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${spin ? "animate-spin" : ""}`.trim()}
        aria-hidden="true"
      />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

export default DashboardPage;
