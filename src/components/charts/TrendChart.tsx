import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import type { MetricValueKind, TrendSeriesModel } from "@/types";
import { NO_DATA_TEXT, formatMetricValue } from "@/utils/format";
import { readChartPalette, seriesColor } from "./chartTheme";
import { useECharts } from "./useECharts";
import type { ChartClickEvent } from "./useECharts";

/**
 * 指标趋势图（ECharts line）。
 *
 * 分层约束（SPEC.md）：
 * - 分桶已由 utils/time.enumerateBuckets + utils/aggregate.computeTrendSeries 完成，
 *   组件只把 points 映射为 series，不得自行分桶或插值；
 * - point.value 为 null 时必须用 ECharts 的断点（connectNulls: false）呈现，
 *   禁止插值成直线，避免把"无数据"误读为"数值连续"；
 * - 参考线只能来自 definition.thresholds 或查询配置，不得在组件里写死目标值。
 */

export interface TrendChartProps {
  series: TrendSeriesModel[];
  /** 是否显示口径阈值参考线 */
  showReferenceLines?: boolean;
  /** 点击数据点下钻到明细 */
  onPointSelect?: (metricId: string, date: string) => void;
  height?: number;
  className?: string;
}

export function TrendChart({
  series,
  showReferenceLines = true,
  onPointSelect,
  height = 300,
  className,
}: TrendChartProps) {
  const handleClick = useMemo(() => {
    if (!onPointSelect) return undefined;
    return (event: ChartClickEvent) => {
      const clicked = series.find(
        (item) => item.definition.name === event.seriesName,
      );
      if (!clicked || event.dataIndex === undefined) return;
      const point = clicked.points[event.dataIndex];
      if (point) onPointSelect(clicked.metricId, point.date);
    };
  }, [onPointSelect, series]);

  const option = useMemo<EChartsOption | null>(() => {
    if (series.length === 0) return null;

    const palette = readChartPalette();
    // 横轴分桶已由 utils/time.enumerateBuckets 对齐，这里直接取首个序列的桶标签
    const labels = series[0].points.map((point) => point.label);

    // 同图可能出现不同量纲（%、ms、次），按 kind 分配纵轴，最多两根
    const kinds: MetricValueKind[] = [];
    for (const item of series) {
      if (!kinds.includes(item.definition.kind))
        kinds.push(item.definition.kind);
    }

    const yAxis = kinds.slice(0, 2).map((kind, index) => ({
      type: "value" as const,
      // 计数类指标强制整数刻度，避免小数刻度被格式化后重复
      minInterval: kind === "count" ? 1 : undefined,
      position: (index === 0 ? "left" : "right") as "left" | "right",
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: palette.axisLabel,
        fontSize: 11,
        formatter: (value: number) =>
          formatMetricValue(value, kind).replace(/\s?(ms|次|天|小时|元)$/, ""),
      },
      splitLine: {
        show: index === 0,
        lineStyle: { color: palette.splitLine, type: "dashed" as const },
      },
    }));

    const echartsSeries = series.map((item, index) => {
      const kind = item.definition.kind;
      const axisIndex = Math.max(0, kinds.slice(0, 2).indexOf(kind));
      const color = seriesColor(palette, index);
      const referenceLines = showReferenceLines
        ? (item.referenceLines ?? [])
        : [];

      return {
        type: "line" as const,
        name: item.definition.name,
        yAxisIndex: axisIndex,
        // 空桶必须断点呈现，禁止插值成直线
        connectNulls: false,
        showSymbol: item.points.length <= 16,
        symbolSize: 5,
        smooth: false,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        emphasis: { focus: "series" as const },
        data: labels.map((label) => {
          const point = item.points.find((p) => p.label === label);
          return point ? point.value : null;
        }),
        markLine:
          referenceLines.length === 0
            ? undefined
            : {
                silent: true,
                symbol: "none",
                lineStyle: {
                  color: palette.health.watch,
                  type: "dashed" as const,
                },
                label: {
                  color: palette.health.watch,
                  fontSize: 11,
                  formatter: (params: unknown) =>
                    referenceLabel(params, referenceLines, kind),
                },
                data: referenceLines.map((line) => ({
                  yAxis: line.value,
                  name: line.label,
                })),
              },
      };
    });

    return {
      animationDuration: 320,
      grid: { left: 8, right: 8, top: 34, bottom: 8, containLabel: true },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: palette.textMuted, fontSize: 12 },
        data: series.map((item) => item.definition.name),
        // 单位并入图例文案（取自 definition.unit），避免轴名与图例在左上角叠字
        formatter: (name: string) => {
          const item = series.find((entry) => entry.definition.name === name);
          return item?.definition.unit
            ? `${name}（${item.definition.unit}）`
            : name;
        },
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: palette.surface,
        borderColor: palette.axisLine,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params: unknown) => tooltipText(params, series),
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: labels,
        axisLine: { lineStyle: { color: palette.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: palette.axisLabel, fontSize: 11 },
      },
      yAxis,
      series: echartsSeries,
    };
  }, [series, showReferenceLines]);

  const { containerRef } = useECharts(option, handleClick);

  if (option === null) {
    return (
      <p
        className={`flex h-24 items-center justify-center rounded-card border border-dashed border-border-strong bg-surface-muted text-sm text-text-subtle ${className ?? ""}`.trim()}
      >
        窗口内无趋势序列数据（{NO_DATA_TEXT}）
      </p>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`print-chart w-full ${className ?? ""}`.trim()}
      style={{ height }}
      role="img"
      aria-label={
        series.length === 0
          ? "分时段趋势图：无序列"
          : `分时段趋势图：${series.map((item) => item.definition.name).join("、")}`
      }
    />
  );
}

/** axis tooltip 入参是宽对象，这里做结构收窄后再渲染 */
interface AxisTooltipItem {
  axisValue?: unknown;
  seriesName?: unknown;
  dataIndex?: unknown;
  value?: unknown;
}

function isTooltipArray(params: unknown): params is AxisTooltipItem[] {
  return Array.isArray(params);
}

function tooltipText(params: unknown, series: TrendSeriesModel[]): string {
  if (!isTooltipArray(params) || params.length === 0) return "";

  const axisValue = params[0].axisValue;
  const head = typeof axisValue === "string" ? axisValue : NO_DATA_TEXT;

  const lines = params.flatMap((item) => {
    const name = typeof item.seriesName === "string" ? item.seriesName : null;
    if (!name) return [];
    const model = series.find((s) => s.definition.name === name);
    if (!model) return [];

    const index = typeof item.dataIndex === "number" ? item.dataIndex : -1;
    const point = model.points[index];
    const valueText = point
      ? formatMetricValue(point.value, model.definition.kind)
      : NO_DATA_TEXT;
    const sampleText =
      point && point.sampleSize !== null ? `（n=${point.sampleSize}）` : "";

    return [`${name}：${valueText}${sampleText}`];
  });

  return [`<strong>${head}</strong>`, ...lines].join("<br/>");
}

/**
 * 参考线标签：只用 utils 给出的 label 与阈值文本，不另造目标值。
 * 阈值数值按该序列的 kind 格式化，与 tooltip、KPI 卡片保持一致。
 */
function referenceLabel(
  params: unknown,
  referenceLines: { label: string; value: number }[],
  kind: MetricValueKind,
): string {
  if (typeof params !== "object" || params === null) return "";
  const name = (params as { name?: unknown }).name;
  if (typeof name !== "string") return "";
  const line = referenceLines.find((item) => item.label === name);
  if (!line) return name;
  return `${line.label} ${formatMetricValue(line.value, kind)}`;
}

export default TrendChart;
