import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import type { FunnelModel, FunnelStage } from "@/types";
import { NO_DATA_TEXT, formatCount, formatPercent } from "@/utils/format";
import {
  funnelStageColors,
  isLightColor,
  readChartPalette,
} from "./chartTheme";
import { useECharts } from "./useECharts";
import type { ChartClickEvent } from "./useECharts";

/**
 * 履约链路漏斗图（ECharts funnel）。
 *
 * 分层约束（SPEC.md）：
 * - 阶段顺序、数量、转化率全部来自 FunnelModel，组件只负责映射成 ECharts option；
 * - 卡点结论由 utils/aggregate.findFunnelBottleneck 计算，组件不得自行找最小值；
 * - count 为 0 的阶段必须保留渲染并标注，不得静默丢弃；
 * - count 为 null 表示"已接通源不覆盖该阶段"，同样保留渲染但标注为无数据，
 *   绝不把 null 当作 0 参与任何判断（SPEC.md：null ≠ 0）；
 * - 图表容器需带 .print-chart 类，保证报告打印视图里不被压缩。
 */

/** ECharts 回调入参是宽对象：这里只做结构收窄，不用 `as` 断言 */
function findStageByName(
  stages: FunnelStage[],
  params: unknown,
): FunnelStage | undefined {
  if (typeof params !== "object" || params === null) return undefined;
  const name = (params as { name?: unknown }).name;
  if (typeof name !== "string") return undefined;
  return stages.find((stage) => stage.label === name);
}

export interface FunnelChartProps {
  funnel: FunnelModel;
  /** 主卡点阶段 key，由 utils 计算后传入，用于高亮 */
  bottleneckKey?: string;
  /** 点击某阶段下钻 */
  onStageSelect?: (stageKey: string) => void;
  /** 图表高度，px */
  height?: number;
  className?: string;
}

export function FunnelChart({
  funnel,
  bottleneckKey,
  onStageSelect,
  height = 320,
  className,
}: FunnelChartProps) {
  const handleClick = useMemo(() => {
    if (!onStageSelect) return undefined;
    return (event: ChartClickEvent) => {
      const stage = funnel.stages.find((item) => item.label === event.name);
      if (stage) onStageSelect(stage.key);
    };
  }, [funnel.stages, onStageSelect]);

  const option = useMemo<EChartsOption | null>(() => {
    if (funnel.stages.length === 0) return null;

    const palette = readChartPalette();
    const stageColors = funnelStageColors(palette, funnel.stages.length);

    return {
      animationDuration: 320,
      color: stageColors,
      tooltip: {
        trigger: "item",
        backgroundColor: palette.surface,
        borderColor: palette.axisLine,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12 },
        formatter: (params: unknown) => {
          const stage = findStageByName(funnel.stages, params);
          if (!stage) return "";

          const isBottleneck = stage.key === bottleneckKey;
          return [
            `<strong>${stage.label}</strong>${isBottleneck ? "（主卡点）" : ""}`,
            `数量：${formatCount(stage.count)}`,
            `相对首阶段：${formatPercent(stage.rateFromFirst)}`,
            `环节转化率：${formatPercent(stage.rateFromPrevious)}`,
          ].join("<br/>");
        },
      },
      series: [
        {
          type: "funnel",
          // 按业务链路顺序渲染，不按数值排序：漏斗形状由 sort: none 决定
          sort: "none",
          gap: 4,
          left: 8,
          right: 8,
          top: 8,
          bottom: 8,
          minSize: "22%",
          maxSize: "100%",
          label: {
            position: "inside",
            color: palette.surface,
            fontSize: 12,
            formatter: (params: unknown) => {
              const stage = findStageByName(funnel.stages, params);
              if (!stage) return "";

              // 无覆盖(null)与真无记录(0)分别标注，两者语义不同
              const countText =
                stage.count === null
                  ? NO_DATA_TEXT
                  : stage.count === 0
                    ? `${formatCount(stage.count)}（无记录）`
                    : formatCount(stage.count);

              if (stage.count === null) {
                return `${stage.label}  ${countText}  已接通源未覆盖`;
              }

              const rateText =
                funnel.stages[0]?.key === stage.key
                  ? "首阶段"
                  : `环节 ${formatPercent(stage.rateFromPrevious)}`;

              return `${stage.label}  ${countText}  ${rateText}`;
            },
          },
          labelLine: { show: false },
          itemStyle: {
            borderColor: palette.surface,
            borderWidth: 1,
          },
          emphasis: {
            label: { fontSize: 12 },
            itemStyle: { shadowBlur: 8, shadowColor: palette.axisLine },
          },
          data: funnel.stages.map((stage, index) => ({
            name: stage.label,
            // ECharts 不接受 null：无覆盖阶段用 0 高度占位，
            // 真实语义由 label / tooltip 的 NO_DATA_TEXT 承载
            value: stage.count ?? 0,
            // 浅色阶段上的标签改用深色文字，保证对比度
            label: {
              color: isLightColor(
                stage.key === bottleneckKey
                  ? palette.health.risk
                  : (stageColors[index] ?? palette.action),
              )
                ? palette.text
                : palette.surface,
            },
            itemStyle:
              stage.key === bottleneckKey
                ? {
                    color: palette.health.risk,
                    borderColor: palette.surface,
                    borderWidth: 1,
                  }
                : undefined,
          })),
        },
      ],
    };
  }, [bottleneckKey, funnel.stages]);

  const { containerRef } = useECharts(option, handleClick);

  const allUncovered = funnel.stages.every((stage) => stage.count === null);
  const allZero = funnel.stages.every((stage) => stage.count === 0);
  const ariaLabel = allUncovered
    ? "全链路转化漏斗：当前已接通数据源未覆盖任何阶段"
    : allZero
      ? "全链路转化漏斗：各阶段均无记录"
      : "全链路转化漏斗图";

  return (
    <div className={className}>
      {option === null ? (
        <p className="flex h-24 items-center justify-center rounded-card border border-dashed border-border-strong bg-surface-muted text-sm text-text-subtle">
          窗口内无漏斗阶段数据（{NO_DATA_TEXT}）
        </p>
      ) : (
        <div
          ref={containerRef}
          className="print-chart w-full"
          style={{ height }}
          role="img"
          aria-label={ariaLabel}
        />
      )}
    </div>
  );
}

export default FunnelChart;
