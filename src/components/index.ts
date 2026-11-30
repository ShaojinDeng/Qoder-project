/**
 * 组件层统一出口。
 *
 * 分层约束（SPEC.md）：组件只渲染不计算。
 * 所有数字必须由页面层从 adapters 取数、经 utils 确定性计算后以 props 传入；
 * 组件内部禁止出现业务常量、目标值、比率计算或写死的演示数字。
 */

export { DemoDataTag, type DemoDataTagProps } from "./common/DemoDataTag";
export {
  ComponentScaffold,
  type ComponentScaffoldProps,
} from "./common/ComponentScaffold";

export { FilterBar, type FilterBarProps } from "./filter/FilterBar";
export { KpiCard, type KpiCardProps } from "./kpi/KpiCard";
export { FunnelChart, type FunnelChartProps } from "./charts/FunnelChart";
export { TrendChart, type TrendChartProps } from "./charts/TrendChart";
export { ParetoChart, type ParetoChartProps } from "./charts/ParetoChart";
export {
  MetricDefinitionPopover,
  type MetricDefinitionPopoverProps,
} from "./kpi/MetricDefinitionPopover";
export { Sparkline, type SparklineProps } from "./kpi/Sparkline";
export {
  ErrorDistributionTable,
  type ErrorDistributionTableProps,
} from "./tables/ErrorDistributionTable";
export { ReportPreview, type ReportPreviewProps } from "./report/ReportPreview";
export {
  ReportConfigPanel,
  type ReportConfigPanelProps,
  type ReportSelectionCatalog,
  type ReportSelectionGroup,
  type ReportSelectionItem,
  type MetricBulkMode,
} from "./report/ReportConfigPanel";
