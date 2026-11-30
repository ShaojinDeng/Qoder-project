import type { ReactNode } from "react";
import type {
  HealthScoreCoverage,
  MetricDefinition,
  SummaryPoint,
} from "@/types";
import {
  HEALTH_LABELS,
  NO_DATA_TEXT,
  formatCount,
  formatMetricValue,
  formatPercent,
} from "@/utils/format";
import {
  COVERAGE_NOTE_CLASS,
  SEVERITY_DOT_CLASS,
  THRESHOLD_LEVELS,
} from "./reportTokens";

/**
 * 报告预览的共享排版原语。
 *
 * 单独成文件的原因：预览（React）、PDF 打印视图与 Markdown 导出
 * 是同一份报告模型的三种呈现，排版常量与小组件在这里集中定义，
 * 避免在章节渲染器里散落重复的表格样式与文案兜底。
 *
 * 分层约束（SPEC.md）：这些原语只渲染传入的字符串/数字，
 * 不做任何比率、汇总或格式化以外的加工。
 *
 * 注意：本文件只导出组件。样式与标签常量放在 reportTokens.ts，
 * 以满足 React Fast Refresh 对组件文件的要求。
 */

/** 小节标题 */
export function BlockTitle({ children }: { children: ReactNode }) {
  return (
    <p className="mb-1 text-[11px] font-semibold uppercase text-text-subtle">
      {children}
    </p>
  );
}

/** 章节内无内容时的说明：不渲染空表格，也不退化成 0 */
export function EmptyNote({ text }: { text: string }) {
  return (
    <p className="rounded-control border border-dashed border-border-strong bg-surface-muted px-2.5 py-2 text-[11px] text-text-subtle">
      {text}
    </p>
  );
}

/**
 * 维度覆盖率提示：数据源分批接入期间，综合得分只覆盖部分维度。
 *
 * 与 utils/scoring.buildCoverage 的 note 同源，组件只负责排版，
 * 不重算覆盖率，也不判断哪些维度算"缺"。
 */
export function CoverageNote({
  coverage,
}: {
  coverage: HealthScoreCoverage;
}) {
  // 全维度覆盖时无需提示，避免在稳定态报告里留噪音
  if (coverage.scoredDomains >= coverage.totalDomains) return null;

  const lowConfidence = coverage.confidence === "low";

  return (
    <p className={COVERAGE_NOTE_CLASS}>
      <span className="font-semibold">
        维度覆盖率 {formatPercent(coverage.coveredWeight, 0)}
        {lowConfidence ? "（低置信）" : ""}
      </span>
      ：{coverage.note}
    </p>
  );
}

/** 报告头元信息项 */
export function MetaItem({
  label,
  value,
  mono = false,
  valueClass,
}: {
  label: string;
  value?: string | null;
  mono?: boolean;
  valueClass?: string;
}) {
  const text = value?.trim() ? value : NO_DATA_TEXT;

  return (
    /* 预览即导出：元信息允许换行完整呈现，不用省略号截断 */
    <div className="flex gap-1.5">
      <dt className="shrink-0 text-text-subtle">{label}</dt>
      <dd
        className={`min-w-0 break-words text-text ${mono ? "font-mono text-[10.5px]" : ""} ${valueClass ?? ""}`.trim()}
      >
        {text}
      </dd>
    </div>
  );
}

/** 摘要要点列表：结论文案 + 数字证据，二者均由 utils/report/verdict 生成 */
export function SummaryBlock({
  title,
  points,
}: {
  title: string;
  points: SummaryPoint[];
}) {
  if (points.length === 0) return null;

  return (
    <div>
      <BlockTitle>{title}</BlockTitle>
      <ul className="space-y-1">
        {points.map((point, index) => (
          <li
            key={`${title}-${index}`}
            className="flex gap-2 text-[11.5px] leading-relaxed"
          >
            <span
              className={`mt-1.5 size-1.5 shrink-0 rounded-full ${SEVERITY_DOT_CLASS[point.severity]}`}
              aria-hidden="true"
            />
            <span className="min-w-0">
              <span className="text-text">{point.text}</span>
              {point.evidence.length > 0 ? (
                <span className="mt-0.5 block text-[10.5px] text-text-subtle">
                  依据：{point.evidence.join("；")}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 口径附录条目：报告对外可解释性的来源 */
export function DefinitionBlock({
  definition,
}: {
  definition: MetricDefinition;
}) {
  const thresholds = definition.thresholds;

  return (
    <div className="print-avoid-break rounded-control border border-border px-2.5 py-2">
      <p className="text-[12px] font-semibold text-text">
        {definition.name}
        <code className="ml-1.5 font-mono text-[10px] font-normal text-text-subtle">
          {definition.code}
        </code>
        {definition.scored === false ? (
          <span className="ml-1.5 rounded-control border border-border-strong bg-surface-sunken px-1 text-[10px] font-normal text-text-subtle">
            不参与打分
          </span>
        ) : null}
      </p>

      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-[11px] leading-relaxed">
        <dt className="text-text-subtle">公式</dt>
        <dd className="text-text">{definition.formula}</dd>

        {definition.numerator ? (
          <>
            <dt className="text-text-subtle">分子</dt>
            <dd className="text-text">{definition.numerator}</dd>
          </>
        ) : null}

        {definition.denominator ? (
          <>
            <dt className="text-text-subtle">分母</dt>
            <dd className="text-text">{definition.denominator}</dd>
          </>
        ) : null}

        <dt className="text-text-subtle">范围</dt>
        <dd className="text-text">{definition.scope}</dd>

        {definition.exclusions && definition.exclusions.length > 0 ? (
          <>
            <dt className="text-text-subtle">排除</dt>
            <dd className="text-text">{definition.exclusions.join("；")}</dd>
          </>
        ) : null}

        {thresholds ? (
          <>
            <dt className="text-text-subtle">分档</dt>
            <dd className="text-text tabular-nums">
              {THRESHOLD_LEVELS.map((level) => (
                <span key={level} className="mr-2">
                  {HEALTH_LABELS[level]}{" "}
                  {formatMetricValue(thresholds[level], definition.kind)}
                </span>
              ))}
              {thresholds.minSample !== undefined
                ? `最小样本 n=${formatCount(thresholds.minSample)}`
                : ""}
            </dd>
          </>
        ) : null}

        {definition.caveats && definition.caveats.length > 0 ? (
          <>
            <dt className="text-text-subtle">局限</dt>
            <dd className="text-text-muted">{definition.caveats.join("；")}</dd>
          </>
        ) : null}

        <dt className="text-text-subtle">来源</dt>
        <dd className="font-mono text-[10.5px] text-text">
          {definition.source} · 口径 {definition.version}
        </dd>
      </dl>
    </div>
  );
}
