import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Gauge,
  Info,
  Lightbulb,
  ListFilter,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  HealthReportModel,
  MetricGroup,
  MetricId,
  SupplierMetricSnapshot,
  SummaryPoint,
  TrendSeriesModel,
} from "@/types";
import { GROUP_META } from "@/adapters";
import { DemoDataTag } from "@/components/common/DemoDataTag";
import { KpiCard } from "@/components/kpi/KpiCard";
import { FunnelChart } from "@/components/charts/FunnelChart";
import { TrendChart } from "@/components/charts/TrendChart";
import { ParetoChart } from "@/components/charts/ParetoChart";
import { ErrorDistributionTable } from "@/components/tables/ErrorDistributionTable";
import { findFunnelBottleneck } from "@/utils/aggregate";
import {
  formatPercent,
  HEALTH_BG_CLASSES,
  HEALTH_LABELS,
  HEALTH_TEXT_CLASSES,
  NO_DATA_TEXT,
  VERDICT_LABELS,
} from "@/utils/format";
import { GRANULARITY_LABELS, PRESET_LABELS, windowLabel } from "@/utils/time";

/**
 * 日常监控看板视图。
 *
 * 分层约束（SPEC.md）：
 * - 本页只负责编排与渲染，所有数字来自 SupplierMetricSnapshot 与
 *   HealthReportModel，不出现任何比率、汇总或阈值判断；
 * - 趋势图的两种视图切换只是对 snapshot.trends 做数组筛选，不重算序列；
 * - 卡点阶段由 utils/aggregate.findFunnelBottleneck 计算后传入图表高亮。
 */

/** KPI 展示分组的固定渲染顺序（技术指标在前） */
const KPI_GROUP_ORDER: MetricGroup[] = ["technical", "business"];

/** 趋势视图的两种固定模式：量级 vs 质量/性能 */
const TREND_VIEWS: {
  id: string;
  label: string;
  metricIds: MetricId[];
}[] = [
  { id: "volume", label: "请求量级趋势", metricIds: ["search_request_count"] },
  {
    id: "quality",
    label: "准确率 / 成功率 / 耗时趋势",
    metricIds: [
      "search_accuracy_rate",
      "order_success_rate",
      "p95_response_ms",
    ],
  },
];

/** 摘要要点严重度到健康度色的映射，只用既有令牌 */
const SEVERITY_DOT_CLASS: Record<SummaryPoint["severity"], string> = {
  info: HEALTH_BG_CLASSES.no_data,
  watch: HEALTH_BG_CLASSES.watch,
  risk: HEALTH_BG_CLASSES.risk,
  critical: HEALTH_BG_CLASSES.critical,
};

export interface DashboardViewProps {
  snapshot: SupplierMetricSnapshot;
  /** 已构建的报告模型，用于诊断摘要卡片（避免页面重复构建） */
  report: HealthReportModel;
  /** 是否开启环比：关闭时卡片不显示对比行 */
  showComparison: boolean;
  className?: string;
}

export function DashboardView({
  snapshot,
  report,
  className,
}: DashboardViewProps) {
  const [trendView, setTrendView] = useState(TREND_VIEWS[0].id);

  const bottleneck = useMemo(
    () => findFunnelBottleneck(snapshot.funnel),
    [snapshot.funnel],
  );

  // 视图切换只做数组筛选：序列本身已由 utils/aggregate.computeTrendSeries 算好
  const trendSeries = useMemo<TrendSeriesModel[]>(() => {
    const view = TREND_VIEWS.find((item) => item.id === trendView);
    const ids = view?.metricIds ?? [];
    return snapshot.trends.filter((series) => ids.includes(series.metricId));
  }, [snapshot.trends, trendView]);

  const summary = useSectionPayload(report, "executive_summary");
  const riskSection = useSectionPayload(report, "risk_and_collaboration");

  return (
    <div className={`space-y-4 ${className ?? ""}`.trim()}>
      <HealthOverview snapshot={snapshot} report={report} />

      <section aria-labelledby="kpi-heading" className="space-y-3">
        <SectionHeading
          id="kpi-heading"
          icon={Gauge}
          title="核心 KPI 指标"
          hint="80/20 为展示分组口径；综合健康度仍按五维权重计算"
        />
        {/* 只按快照盖章的 group 筛选，分组与排序不在组件里重算 */}
        {KPI_GROUP_ORDER.map((group) => {
          const meta = GROUP_META[group];
          const cards = snapshot.kpiCards.filter(
            (card) => card.group === group,
          );
          if (cards.length === 0) return null;

          return (
            <div key={group}>
              <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-xs font-semibold text-text-muted">
                {meta.label}
                <span className="font-normal text-[11px] text-text-subtle">
                  {meta.hint}
                </span>
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
                {cards.map((card) => (
                  <KpiCard key={card.metric.id} card={card} />
                ))}
              </div>
            </div>
          );
        })}
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          icon={ListFilter}
          title="全链路转化漏斗"
          subtitle={bottleneck.label}
        >
          <FunnelChart
            funnel={snapshot.funnel}
            bottleneckKey={bottleneck.key}
            height={320}
          />
        </Panel>

        <Panel
          icon={Activity}
          title="分时段趋势"
          subtitle={`${GRANULARITY_LABELS[snapshot.window.granularity]}粒度 · 空桶以断点呈现`}
          toolbar={
            <div
              className="no-print flex shrink-0 items-center gap-0.5 rounded-control border border-border bg-surface-muted p-0.5"
              role="group"
              aria-label="趋势视图切换"
            >
              {TREND_VIEWS.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  onClick={() => setTrendView(view.id)}
                  aria-pressed={trendView === view.id}
                  className={`h-7 rounded-control px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300 ${
                    trendView === view.id
                      ? "bg-surface text-action-700 shadow-sm"
                      : "text-text-subtle hover:text-text-muted"
                  }`}
                >
                  {view.label}
                </button>
              ))}
            </div>
          }
        >
          <TrendChart series={trendSeries} height={320} />
        </Panel>
      </div>

      <section aria-labelledby="error-heading">
        <SectionHeading
          id="error-heading"
          icon={AlertTriangle}
          title="失败与拦截原因分布"
        />
        <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Panel title="帕累托分布">
            <ParetoChart
              distribution={snapshot.errorDistribution}
              height={320}
            />
          </Panel>
          <ErrorDistributionTable
            distribution={snapshot.errorDistribution}
            maxRows={8}
          />
        </div>
      </section>

      <section aria-labelledby="diagnosis-heading">
        <SectionHeading
          id="diagnosis-heading"
          icon={Lightbulb}
          title="诊断摘要"
          hint="行动项可在体检报告视图中编辑"
        />
        <div className="grid gap-4 lg:grid-cols-2">
          <DiagnosisCard
            icon={ShieldCheck}
            title="核心亮点"
            points={summary?.highlights ?? []}
          />
          <DiagnosisCard
            icon={AlertTriangle}
            title="异常风险点"
            points={summary?.risks ?? []}
            emptyText="本期未触发风险规则。"
          />
        </div>

        {riskSection && riskSection.diagnostics ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {riskSection.diagnostics.map((diagnostic) => (
              <div
                key={diagnostic.label}
                className="print-avoid-break rounded-card border border-border bg-surface px-3.5 py-2.5"
              >
                <p className="flex items-baseline justify-between gap-2 text-xs font-semibold text-text-muted">
                  <span className="truncate">{diagnostic.label}</span>
                  <span className="shrink-0 tabular-nums text-sm text-text">
                    {diagnostic.status}
                  </span>
                </p>
                {diagnostic.detail ? (
                  <p className="mt-1 text-[11px] leading-relaxed text-text-subtle">
                    {diagnostic.detail}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/**
 * 从报告模型中取指定章节的 payload。
 * 用 id 作为判别字段收窄，避免 `as` 断言（SPEC.md）。
 */
function useSectionPayload(
  report: HealthReportModel,
  id: "executive_summary",
): SummaryPayload | undefined;
function useSectionPayload(
  report: HealthReportModel,
  id: "risk_and_collaboration",
): RiskPayload | undefined;
function useSectionPayload(
  report: HealthReportModel,
  id: "executive_summary" | "risk_and_collaboration",
): SummaryPayload | RiskPayload | undefined {
  return useMemo(() => {
    for (const section of report.sections) {
      if (section.id === id) return section.payload;
    }
    return undefined;
  }, [report.sections, id]);
}

type SummaryPayload = Extract<
  HealthReportModel["sections"][number],
  { id: "executive_summary" }
>["payload"];
type RiskPayload = Extract<
  HealthReportModel["sections"][number],
  { id: "risk_and_collaboration" }
>["payload"];

/** 顶部健康总览条：综合得分 + 各维度得分 + 主要扣分项 */
function HealthOverview({
  snapshot,
  report,
}: {
  snapshot: SupplierMetricSnapshot;
  report: HealthReportModel;
}) {
  const { healthScore, supplier, window: timeWindow } = snapshot;
  const levelClass = HEALTH_TEXT_CLASSES[healthScore.level];

  return (
    <section
      className="print-avoid-break rounded-card border border-border bg-surface"
      aria-label="健康总览"
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-normal text-text">
              {supplier.name}
            </h2>
            <span className="font-mono text-xs text-text-subtle">
              {supplier.code}
            </span>
            <DemoDataTag origin={snapshot.origin} size="sm" />
          </div>
          <p className="mt-1 text-xs text-text-muted">
            {supplier.category ?? NO_DATA_TEXT}
            {supplier.persona ? ` · ${supplier.persona}` : ""} ·{" "}
            {windowLabel(timeWindow)} · {PRESET_LABELS[timeWindow.preset]}
          </p>
        </div>

        {/* 得分只呈现一次：右侧圆环与数字重复，已按克制原则移除 */}
        <div className="ml-auto text-right">
          <p className="text-[11px] text-text-subtle">综合健康度</p>
          <p
            className={`text-[30px] font-semibold leading-none tabular-nums ${levelClass}`}
          >
            {healthScore.totalScore}
            <span className="ml-0.5 text-sm font-normal text-text-subtle">
              /100
            </span>
          </p>
          <p className={`mt-1 text-xs font-semibold ${levelClass}`}>
            {HEALTH_LABELS[healthScore.level]} ·{" "}
            {VERDICT_LABELS[report.verdict]}
          </p>
        </div>
      </div>

      <div className="grid gap-x-5 gap-y-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-5">
        {healthScore.dimensions.map((dimension) => {
          // 该域只有诊断型指标时 utils/scoring 记 score=0 + status=no_data，
          // 此时必须按"无数据"呈现，不能让用户读成"得了 0 分"。
          const noData = dimension.status === "no_data";
          const scoreText = noData ? NO_DATA_TEXT : String(dimension.score);
          const contributionText = noData
            ? NO_DATA_TEXT
            : String(dimension.weightedContribution);

          return (
            <div key={dimension.domain} className="min-w-0">
              <p className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate text-text-muted">
                  {dimension.label}
                </span>
                <span
                  className={`shrink-0 font-semibold tabular-nums ${HEALTH_TEXT_CLASSES[dimension.status]}`}
                >
                  {scoreText}
                </span>
              </p>
              {/* 条形宽度直接映射 utils/scoring 给出的 0-100 得分 */}
              <div
                className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken"
                role="img"
                aria-label={`${dimension.label} 得分 ${scoreText}`}
              >
                <div
                  className={`h-full rounded-full ${HEALTH_BG_CLASSES[dimension.status]}`}
                  style={{ width: noData ? "0%" : `${dimension.score}%` }}
                />
              </div>
              <p className="mt-0.5 text-[10.5px] text-text-subtle">
                权重 {formatPercent(dimension.weight, 0)} · 贡献{" "}
                {contributionText}
                {noData ? "（不计入总分）" : ""}
              </p>
            </div>
          );
        })}
      </div>

      {/* 数据源分批接入期间，总分只覆盖部分维度：必须与得分同时告知覆盖范围 */}
      {healthScore.coverage.scoredDomains <
      healthScore.coverage.totalDomains ? (
        <div className="border-t border-border bg-surface-muted px-4 py-2.5">
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-text-muted">
            <Info
              className={`mt-0.5 size-3.5 shrink-0 ${
                healthScore.coverage.confidence === "low"
                  ? "text-status-watch"
                  : "text-text-subtle"
              }`}
              aria-hidden="true"
            />
            <span>
              <span className="font-semibold">
                维度覆盖率{" "}
                <span className="tabular-nums">
                  {formatPercent(healthScore.coverage.coveredWeight, 0)}
                </span>
                {healthScore.coverage.confidence === "low" ? " · 低置信" : ""}
              </span>
              ：{healthScore.coverage.note}
            </span>
          </p>
        </div>
      ) : null}

      {healthScore.topIssues.length > 0 ? (
        <div className="border-t border-border px-4 py-2.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-text-subtle">
            <Sparkles
              className="size-3.5 shrink-0 text-status-watch"
              aria-hidden="true"
            />
            <span className="shrink-0 font-semibold text-text-muted">
              主要扣分项
            </span>
            {healthScore.topIssues.map((issue) => (
              <span
                key={issue.metricId}
                className="rounded-control border border-border bg-surface-muted px-1.5 py-0.5 text-text-muted"
              >
                {issue.label}
                <span className="ml-1 tabular-nums text-text-subtle">
                  -{issue.impact}
                </span>
              </span>
            ))}
          </p>
        </div>
      ) : null}
    </section>
  );
}

/** 图表面板：统一标题栏与留白，图表自适应容器宽度 */
function Panel({
  icon: Icon,
  title,
  subtitle,
  toolbar,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  subtitle?: string;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="print-avoid-break overflow-hidden rounded-card border border-border bg-surface">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold tracking-normal text-text">
            {Icon ? (
              <Icon
                className="size-4 shrink-0 text-action-600"
                aria-hidden="true"
              />
            ) : null}
            {title}
          </h3>
          {subtitle ? (
            <p className="mt-0.5 truncate text-[11px] text-text-subtle">
              {subtitle}
            </p>
          ) : null}
        </div>
        {toolbar ? <div className="ml-auto">{toolbar}</div> : null}
      </header>
      <div className="px-3 py-3">{children}</div>
    </section>
  );
}

function SectionHeading({
  id,
  icon: Icon,
  title,
  hint,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  hint?: string;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <h2
        id={id}
        className="flex items-center gap-1.5 text-sm font-semibold tracking-normal text-text"
      >
        <Icon className="size-4 text-action-600" aria-hidden="true" />
        {title}
      </h2>
      {hint ? <p className="text-[11px] text-text-subtle">{hint}</p> : null}
    </div>
  );
}

/** 诊断卡片：亮点 / 风险要点，文案与证据均来自 utils/report/verdict */
function DiagnosisCard({
  icon: Icon,
  title,
  points,
  emptyText,
}: {
  icon: LucideIcon;
  title: string;
  points: SummaryPoint[];
  emptyText?: string;
}) {
  return (
    <div className="print-avoid-break rounded-card border border-border bg-surface px-4 py-3">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold tracking-normal text-text">
        <Icon className="size-4 text-action-600" aria-hidden="true" />
        {title}
        <span className="ml-auto text-[11px] font-normal text-text-subtle">
          {points.length} 项
        </span>
      </h3>

      {points.length === 0 ? (
        <p className="mt-2 text-xs text-text-subtle">
          {emptyText ?? "本期无相关条目。"}
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {points.map((point, index) => (
            <li
              key={`${title}-${index}`}
              className="flex gap-2 text-xs leading-relaxed"
            >
              <span
                className={`mt-1.5 size-1.5 shrink-0 rounded-full ${SEVERITY_DOT_CLASS[point.severity]}`}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="text-text">{point.text}</span>
                {point.evidence.length > 0 ? (
                  <span className="mt-0.5 block text-[10.5px] text-text-subtle">
                    {point.evidence.join("；")}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default DashboardView;
