import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import type { HealthLevel, TrendPoint } from "@/types";
import { useECharts } from "@/components/charts/useECharts";
import { readChartPalette, seriesColor } from "@/components/charts/chartTheme";
import { HEALTH_COLORS } from "@/utils/format";

/**
 * KPI 卡片内的迷你趋势线。
 *
 * 只把已有的 TrendPoint 序列画成线：不分桶、不插值、不标注数值，
 * 空桶（value 为 null）以断点呈现，与主趋势图口径一致。
 */

export interface SparklineProps {
  points: TrendPoint[];
  status: HealthLevel;
  height?: number;
  className?: string;
}

export function Sparkline({
  points,
  status,
  height = 36,
  className,
}: SparklineProps) {
  const option = useMemo<EChartsOption | null>(() => {
    if (points.length === 0) return null;

    const palette = readChartPalette();
    const color = HEALTH_COLORS[status] ?? seriesColor(palette, 0);

    return {
      animation: false,
      grid: { left: 1, right: 1, top: 4, bottom: 1 },
      xAxis: { type: "category", show: false, boundaryGap: false },
      // 36px 高的迷你图放不下刻度：只显示形态，数值口径交给主趋势图与卡片
      yAxis: { type: "value", show: false, min: "dataMin", max: "dataMax" },
      series: [
        {
          type: "line",
          data: points.map((point) => point.value),
          connectNulls: false,
          showSymbol: false,
          smooth: false,
          lineStyle: { width: 1.5, color },
          areaStyle: { color, opacity: 0.12 },
        },
      ],
      tooltip: { show: false },
    };
  }, [points, status]);

  const { containerRef } = useECharts(option);

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className={`w-full ${className ?? ""}`.trim()}
      aria-hidden="true"
    />
  );
}

export default Sparkline;
