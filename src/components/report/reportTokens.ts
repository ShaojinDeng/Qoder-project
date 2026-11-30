import type { HealthLevel, SummaryPoint } from "@/types";
import { HEALTH_BG_CLASSES } from "@/utils/format";

/**
 * 报告排版令牌（纯常量，不含组件）。
 *
 * 与 reportPrimitives.tsx 拆开的原因：React Fast Refresh 要求组件文件只导出
 * 组件，把常量混在一起会让报告章节的热更新整文件失效。
 *
 * 分层约束（SPEC.md）：这里只定义样式与文案映射，不含任何数值加工。
 */

/** 报告内表格的统一样式（A4 文档密度，比看板表格更紧凑） */
export const REPORT_TABLE_CLASS =
  "w-full border-collapse text-[11.5px] leading-relaxed print-avoid-break";
export const REPORT_TH_CLASS =
  "border border-border-strong bg-surface-muted px-2 py-1.5 text-left text-[11px] font-semibold text-text-muted";
export const REPORT_TD_CLASS =
  "border border-border-strong px-2 py-1.5 align-top text-text";
export const REPORT_TD_NUM = `${REPORT_TD_CLASS} text-right tabular-nums whitespace-nowrap`;

/** 帕累托主因行的统一底色（与 ★ 标记配套） */
export const REPORT_HIGHLIGHT_ROW_CLASS = "bg-status-risk/5";

/**
 * 维度覆盖率提示样式。低置信时用预警色描边，稳定态用中性灰，
 * 与 EmptyNote 同为"说明性"块，不抢正文视觉权重。
 */
export const COVERAGE_NOTE_CLASS =
  "rounded-control border border-border-strong border-l-2 border-l-status-watch bg-surface-muted px-2.5 py-2 text-[11px] leading-relaxed text-text-muted";

/** 严重度到健康度色的映射：只用既有令牌，不另造色值 */
export const SEVERITY_DOT_CLASS: Record<SummaryPoint["severity"], string> = {
  info: HEALTH_BG_CLASSES.no_data,
  watch: HEALTH_BG_CLASSES.watch,
  risk: HEALTH_BG_CLASSES.risk,
  critical: HEALTH_BG_CLASSES.critical,
};

/** 风险等级中文标签 */
export const RISK_LEVEL_LABELS: Record<
  "low" | "medium" | "high" | "critical",
  string
> = {
  low: "低",
  medium: "中",
  high: "高",
  critical: "严重",
};

/**
 * 口径分档展示顺序。ThresholdRule 只有这三档边界值，
 * critical 是"越过 risk 边界"的语义档，没有独立数值，故不在附录里列出。
 */
export const THRESHOLD_LEVELS: Exclude<HealthLevel, "critical" | "no_data">[] =
  ["healthy", "watch", "risk"];
