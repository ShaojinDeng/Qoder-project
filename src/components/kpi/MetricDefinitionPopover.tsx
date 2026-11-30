import { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import type { MetricDefinition } from "@/types";
import { HEALTH_LABELS, NO_DATA_TEXT, formatMetricValue } from "@/utils/format";

/**
 * 指标口径说明浮层（`(i)`）。
 *
 * 分层约束（SPEC.md）：
 * - 只渲染调用方传入的 `MetricDefinition`，不在组件内补写口径文案；
 * - 阈值分档直接取 definition.thresholds，禁止在组件里写死目标值；
 * - 浮层内容即报告口径附录的同一份数据，保证看板与导出说明一致。
 */

export interface MetricDefinitionPopoverProps {
  definition: MetricDefinition;
  /** 无障碍标签，缺省取指标名 */
  label?: string;
  className?: string;
}

export function MetricDefinitionPopover({
  definition,
  label,
  className,
}: MetricDefinitionPopoverProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);

  // 点击浮层外部关闭；悬停打开后仍允许点击固定，便于复制口径文案
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (!root) return;
      if (!(event.target instanceof Node) || !root.contains(event.target)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const ariaLabel = label ?? definition.name;

  return (
    <span
      ref={rootRef}
      className={`relative inline-flex ${className ?? ""}`.trim()}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={`查看「${ariaLabel}」的统计口径`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex size-5 items-center justify-center rounded-control text-text-subtle transition-colors hover:bg-surface-sunken hover:text-action-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
      >
        <Info className="size-3.5" aria-hidden="true" />
      </button>

      {open ? (
        <span
          role="tooltip"
          className="absolute right-0 top-7 z-30 block w-80 cursor-auto rounded-card border border-border-strong bg-surface p-3 text-left shadow-lg print:hidden"
        >
          <DefinitionBody definition={definition} />
        </span>
      ) : null}
    </span>
  );
}

/** 阈值分档的一行文本；无阈值时显示占位符而不是猜一个数 */
function ThresholdLine({ definition }: { definition: MetricDefinition }) {
  const { thresholds, kind, direction } = definition;

  if (!thresholds) {
    return <Row label="阈值分档" value={NO_DATA_TEXT} />;
  }

  const value = (raw: number) => formatMetricValue(raw, kind);
  const arrow = direction === "higher_is_better" ? "≥" : "≤";
  const text = `${HEALTH_LABELS.healthy} ${arrow} ${value(thresholds.healthy)}｜${HEALTH_LABELS.watch} ${value(thresholds.watch)}｜${HEALTH_LABELS.risk} ${value(thresholds.risk)}`;

  return (
    <Row
      label="阈值分档"
      value={text}
      extra={
        thresholds.minSample === undefined
          ? undefined
          : `最小样本量 ${formatMetricValue(thresholds.minSample, "count")}`
      }
    />
  );
}

function Row({
  label,
  value,
  extra,
}: {
  label: string;
  value?: string;
  extra?: string;
}) {
  return (
    <span className="mt-1.5 block">
      <span className="block text-[11px] font-semibold text-text-subtle">
        {label}
      </span>
      <span className="block text-xs text-text">{value ?? NO_DATA_TEXT}</span>
      {extra ? (
        <span className="mt-0.5 block text-[11px] text-text-subtle">
          {extra}
        </span>
      ) : null}
    </span>
  );
}

/** 浮层正文：口径附录的精简版，字段一一对应 MetricDefinition */
function DefinitionBody({ definition }: { definition: MetricDefinition }) {
  return (
    <span className="block">
      <span className="flex items-baseline gap-2">
        <strong className="text-sm font-semibold text-text">
          {definition.name}
        </strong>
        <code className="font-mono text-[11px] text-text-subtle">
          {definition.code}
        </code>
      </span>

      <Row label="计算公式" value={definition.formula} />
      {definition.numerator ? (
        <Row label="分子口径" value={definition.numerator} />
      ) : null}
      {definition.denominator ? (
        <Row label="分母口径" value={definition.denominator} />
      ) : null}
      <Row label="统计范围" value={definition.scope} />
      <ThresholdLine definition={definition} />

      {definition.exclusions?.length ? (
        <Row label="排除项" value={definition.exclusions.join("；")} />
      ) : null}
      {definition.caveats?.length ? (
        <Row label="已知局限" value={definition.caveats.join("；")} />
      ) : null}

      <span className="mt-2 block border-t border-border pt-2">
        <Row
          label="数据来源"
          value={definition.source}
          extra={`口径版本 ${definition.version}${definition.owner ? `｜负责人 ${definition.owner}` : ""}`}
        />
      </span>
    </span>
  );
}

export default MetricDefinitionPopover;
