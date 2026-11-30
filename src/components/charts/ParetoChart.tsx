import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import type { ErrorDistributionModel } from "@/types";
import {
  FAILURE_STAGE_LABELS,
  NO_DATA_TEXT,
  formatCount,
  formatPercent,
} from "@/utils/format";
import { readChartPalette } from "./chartTheme";
import { useECharts } from "./useECharts";

/**
 * 失败与不准原因的帕累托图：柱为发生次数，折线为累计占比。
 *
 * 分层约束（SPEC.md）：
 * - 次数、占比、累计占比、帕累托主因截断全部来自 ErrorDistributionModel，
 *   组件只把这些已算好的字段映射成 ECharts option；
 * - 帕累托主因（index < paretoCutCount）用关注色高亮，与明细表的星号一致；
 * - 归属方不在此图着色，避免与"严重度"语义混淆，明细表里单独列示。
 */

export interface ParetoChartProps {
  distribution: ErrorDistributionModel;
  /** 最多绘制的分类数，超出的分类不出现在图中（明细表仍完整展示） */
  maxRows?: number;
  height?: number;
  className?: string;
}

/** 分类轴标签：阶段 + 原因名，过长时截断，完整文案交给 tooltip */
function axisLabel(row: { stage?: string; label: string }): string {
  const prefix =
    row.stage && row.stage in FAILURE_STAGE_LABELS
      ? `${FAILURE_STAGE_LABELS[row.stage as keyof typeof FAILURE_STAGE_LABELS]}·`
      : "";
  const text = `${prefix}${row.label}`;
  return text.length > 12 ? `${text.slice(0, 12)}…` : text;
}

export function ParetoChart({
  distribution,
  maxRows = 8,
  height = 300,
  className,
}: ParetoChartProps) {
  const option = useMemo<EChartsOption | null>(() => {
    if (distribution.rows.length === 0) return null;

    const palette = readChartPalette();
    const rows = distribution.rows.slice(0, maxRows);
    const labels = rows.map(axisLabel);

    return {
      animationDuration: 320,
      grid: { left: 8, right: 8, top: 34, bottom: 8, containLabel: true },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: palette.textMuted, fontSize: 12 },
        data: ["发生次数", "累计占比"],
      },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: palette.surface,
        borderColor: palette.axisLine,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params: unknown) => tooltipText(params, rows),
      },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: palette.axisLine } },
        axisTick: { show: false },
        axisLabel: {
          color: palette.axisLabel,
          fontSize: 11,
          interval: 0,
          rotate: labels.length > 5 ? 24 : 0,
        },
      },
      yAxis: [
        {
          type: "value",
          name: "次数",
          nameTextStyle: { color: palette.textSubtle, fontSize: 11 },
          // 次数为整数度量：强制整数刻度，避免 0.33 这类刻度被格式化后重复显示
          minInterval: 1,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: palette.axisLabel,
            fontSize: 11,
            formatter: (value: number) => formatCount(value),
          },
          splitLine: {
            lineStyle: { color: palette.splitLine, type: "dashed" },
          },
        },
        {
          type: "value",
          name: "累计占比",
          max: 1,
          nameTextStyle: { color: palette.textSubtle, fontSize: 11 },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: palette.axisLabel,
            fontSize: 11,
            formatter: (value: number) => formatPercent(value, 0),
          },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "发生次数",
          type: "bar",
          barMaxWidth: 34,
          data: rows.map((row, index) => ({
            value: row.count,
            itemStyle: {
              color:
                index < distribution.paretoCutCount
                  ? palette.health.risk
                  : palette.brand,
              borderRadius: [2, 2, 0, 0],
            },
          })),
        },
        {
          name: "累计占比",
          type: "line",
          yAxisIndex: 1,
          symbol: "circle",
          symbolSize: 5,
          lineStyle: { width: 2, color: palette.textMuted },
          itemStyle: { color: palette.textMuted },
          data: rows.map((row) => row.cumulativeShare),
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: {
              color: palette.health.watch,
              type: "dashed",
            },
            label: {
              // 放在网格内侧，避免压住右轴刻度或溢出画布
              position: "insideEndTop",
              color: palette.health.watch,
              fontSize: 11,
              formatter: () =>
                `帕累托阈值 ${formatPercent(distribution.paretoThreshold, 0)}`,
            },
            data: [{ yAxis: distribution.paretoThreshold }],
          },
        },
      ],
    };
  }, [distribution, maxRows]);

  const { containerRef } = useECharts(option);

  if (option === null) {
    return (
      <p
        className={`flex h-24 items-center justify-center rounded-card border border-dashed border-border-strong bg-surface-muted text-sm text-text-subtle ${className ?? ""}`.trim()}
      >
        窗口内无失败与不准原因记录（{NO_DATA_TEXT}）
      </p>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`print-chart w-full ${className ?? ""}`.trim()}
      style={{ height }}
      role="img"
      aria-label="失败与不准原因帕累托图"
    />
  );
}

interface ParetoTooltipItem {
  dataIndex?: unknown;
  seriesName?: unknown;
  value?: unknown;
}

function isTooltipArray(params: unknown): params is ParetoTooltipItem[] {
  return Array.isArray(params);
}

/** axis tooltip 入参是宽对象，这里做结构收窄后再渲染 */
function tooltipText(
  params: unknown,
  rows: ErrorDistributionModel["rows"],
): string {
  if (!isTooltipArray(params) || params.length === 0) return "";

  const first = params[0];
  const index = typeof first.dataIndex === "number" ? first.dataIndex : -1;
  const row = rows[index];
  if (!row) return "";

  const stageText = row.stage ? FAILURE_STAGE_LABELS[row.stage] : NO_DATA_TEXT;

  const lines = params.flatMap((item) => {
    const name = typeof item.seriesName === "string" ? item.seriesName : null;
    if (!name) return [];
    if (name === "发生次数") return [`${name}：${formatCount(row.count)}`];
    if (name === "累计占比") {
      return [`${name}：${formatPercent(row.cumulativeShare)}`];
    }
    return [];
  });

  return [
    `<strong>${row.label}</strong>`,
    `阶段：${stageText}`,
    `占比：${formatPercent(row.share)}`,
    ...lines,
  ].join("<br/>");
}

export default ParetoChart;
