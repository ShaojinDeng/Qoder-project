import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import type { KpiCardModel, MetricComparison } from "@/types";
import { DemoDataTag } from "@/components/common/DemoDataTag";
import { MetricDefinitionPopover } from "./MetricDefinitionPopover";
import { Sparkline } from "./Sparkline";
import {
  HEALTH_BG_CLASSES,
  HEALTH_LABELS,
  HEALTH_TEXT_CLASSES,
  formatDelta,
  formatDeltaRate,
  formatMetricValue,
  formatSampleSize,
} from "@/utils/format";

/**
 * KPI 卡片：单个核心指标的当前值、环比、样本量与健康度。
 *
 * 分层约束（SPEC.md）：
 * - 数字只能来自 KpiCardModel.metric，组件不得重新计算比率或环比；
 * - 展示文案直接用 metric.displayValue（由 utils/format 生成），不得二次拼装；
 * - metric.value 为 null 时渲染 NO_DATA_TEXT（"—"），绝不退化成 "0"；
 * - origin 含 demo 时必须渲染 <DemoDataTag />。
 */

export interface KpiCardProps {
  card: KpiCardModel;
  /** 点击卡片下钻（如跳转到该指标的趋势或明细） */
  onSelect?: (metricId: KpiCardModel["metric"]["id"]) => void;
  /** 是否高亮选中态 */
  selected?: boolean;
  className?: string;
}

export function KpiCard({
  card,
  onSelect,
  selected = false,
  className,
}: KpiCardProps) {
  const { metric, title, caption } = card;
  const { definition, status } = metric;

  const sample = formatSampleSize(
    metric.sampleSize,
    definition.thresholds?.minSample,
  );

  const interactive = Boolean(onSelect);
  const cardClass = [
    "group relative flex w-full flex-col rounded-card border bg-surface p-3.5 text-left",
    "print-avoid-break transition-colors",
    selected
      ? "border-action-500 ring-1 ring-action-500"
      : "border-border hover:border-border-strong",
    interactive ? "cursor-pointer" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const body = (
    <>
      {/* 标题行：指标名 + 口径浮层 + 演示标记 */}
      <span className="flex items-start gap-1.5 pr-1">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-text-muted">
            {title}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-text-subtle">
            {caption}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
          <DemoDataTag origin={metric.origin} size="sm" />
          <MetricDefinitionPopover definition={definition} label={title} />
        </span>
      </span>

      {/* 主数值 + 健康度 */}
      <span className="mt-3 flex items-end justify-between gap-2">
        <span
          className={`text-[26px] font-semibold leading-none tracking-normal tabular-nums ${HEALTH_TEXT_CLASSES[status]}`}
        >
          {metric.displayValue}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            className={`size-1.5 rounded-full ${HEALTH_BG_CLASSES[status]}`}
            aria-hidden="true"
          />
          <span
            className={`text-[11px] font-semibold ${HEALTH_TEXT_CLASSES[status]}`}
          >
            {HEALTH_LABELS[status]}
          </span>
        </span>
      </span>

      {/* 环比：未开启对比时 comparison 为 null，整行不渲染 */}
      <span className="mt-2 flex h-5 items-center gap-2 text-[11px]">
        {metric.comparison ? (
          <ComparisonLine comparison={metric.comparison} metric={metric} />
        ) : (
          <span className="text-text-subtle">未开启周期对比</span>
        )}
      </span>

      <Sparkline points={card.sparkline} status={status} />

      {/* 样本量：低置信度时用关注色提示，不改数字本身 */}
      {/* 指标代码已在口径浮层与报告附录中呈现，卡片不再重复 */}
      <span
        className={`mt-1 block text-[11px] text-text-subtle ${sample.lowConfidence ? "text-status-watch" : ""}`.trim()}
      >
        {sample.text}
        {sample.lowConfidence ? "（低样本，置信度有限）" : ""}
      </span>
    </>
  );

  // 交互态用原生 button（可聚焦、可回车触发），纯展示态用 div，避免无意义焦点位
  return interactive ? (
    <button
      type="button"
      className={cardClass}
      onClick={() => onSelect?.(metric.id)}
    >
      {body}
    </button>
  ) : (
    <div className={cardClass}>{body}</div>
  );
}

/** 环比行：方向图标 + 绝对变化 + 相对变化率 */
function ComparisonLine({
  comparison,
  metric,
}: {
  comparison: MetricComparison;
  metric: KpiCardModel["metric"];
}) {
  const { trend } = comparison;
  const textClass =
    trend === "improved"
      ? "text-status-healthy"
      : trend === "worsened"
        ? "text-status-risk"
        : "text-text-muted";

  return (
    <>
      <span className={`inline-flex items-center gap-1 ${textClass}`}>
        <TrendIcon trend={trend} />
        <span className="tabular-nums">{formatDelta(metric)}</span>
      </span>
      <span className="text-text-subtle">
        上期{" "}
        <span className="tabular-nums">
          {formatMetricValue(comparison.previous, metric.definition.kind)}
        </span>
      </span>
      <span className={`tabular-nums ${textClass}`}>
        {formatDeltaRate(comparison.deltaRate)}
      </span>
    </>
  );
}

function TrendIcon({ trend }: { trend: MetricComparison["trend"] }) {
  if (trend === "improved") {
    return <ArrowUpRight className="size-3.5" aria-hidden="true" />;
  }
  if (trend === "worsened") {
    return <ArrowDownRight className="size-3.5" aria-hidden="true" />;
  }
  return <Minus className="size-3.5" aria-hidden="true" />;
}

export default KpiCard;
