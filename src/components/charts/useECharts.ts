import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import * as echarts from "echarts";
import type { EChartsOption, EChartsType } from "echarts";

/**
 * ECharts 生命周期 hook：初始化、随容器尺寸自适应、卸载销毁。
 *
 * 只负责"把已经算好的 option 画出来"，不参与任何数据加工：
 * option 由调用方（图表组件）用 `useMemo` 基于只读模型构造。
 */

/** 图表点击事件的宽松视图：只取表现层需要的字段 */
export interface ChartClickEvent {
  dataIndex?: number;
  seriesIndex?: number;
  name?: string;
  seriesName?: string;
}

export interface UseEChartsResult {
  containerRef: RefObject<HTMLDivElement | null>;
  chartRef: RefObject<EChartsType | null>;
}

/** 事件参数收窄：ECharts 回调入参是宽对象，这里只确认它是对象 */
function isChartEvent(value: unknown): value is ChartClickEvent {
  return typeof value === "object" && value !== null;
}

export function useECharts(
  option: EChartsOption | null,
  onClick?: (event: ChartClickEvent) => void,
): UseEChartsResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const clickRef = useRef(onClick);

  // 回调放 ref：点击处理器只绑定一次，避免每次渲染重绑事件
  useEffect(() => {
    clickRef.current = onClick;
  }, [onClick]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = echarts.init(container, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    chart.on("click", (params: unknown) => {
      if (!isChartEvent(params)) return;
      clickRef.current?.(params);
    });

    // 侧栏折叠、窗口缩放、Tab 切换都会改变容器尺寸，交给 ResizeObserver 统一处理
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(container);

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !option) return;
    // notMerge：切换供应商/窗口后旧序列必须整体替换，避免残影
    chart.setOption(option, { notMerge: true });
  }, [option]);

  return { containerRef, chartRef };
}
