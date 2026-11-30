import type {
  HealthReportModel,
  ReportExportOptions,
  ReportExportResult,
} from "@/types";
import { exportReportMarkdown, renderReportMarkdown } from "./exportMarkdown";
import {
  downloadReportPrintHtml,
  exportReportPrint,
  renderReportPrintHtml,
} from "./exportPrint";

/**
 * 报告层统一出口。
 *
 * 页面只允许从这里导入：
 *   const report = buildReport({ snapshot, query, dataset, generatedAt });
 *   exportReport(report, { format: "pdf", externalAudience: true });
 *
 * 分层约束（SPEC.md）：报告层零计算，只渲染 utils 已经算好的数字。
 */

export {
  buildReport,
  buildReportId,
  collectDefinitions,
  defaultReportFileName,
  listSectionIds,
  selectSections,
} from "./buildReport";
export type { BuildReportInput } from "./buildReport";

export { buildReportSections, dedupeDefinitions } from "./sections";

export {
  resolveVerdict,
  verdictLabel,
  metricEvidence,
  buildHighlights,
  buildRisks,
  buildOverallStatement,
  buildParetoConclusion,
  buildLimitations,
} from "./verdict";

export { buildRiskItems, buildImprovementActions } from "./actions";

export {
  exportReportMarkdown,
  renderReportMarkdown,
  triggerDownload,
} from "./exportMarkdown";

export {
  exportReportPrint,
  downloadReportPrintHtml,
  renderReportPrintHtml,
  openPrintView,
} from "./exportPrint";

/**
 * 一键导出《供应商体检报告》。
 *
 * - markdown：下载 .md 文件
 * - pdf：渲染打印视图并调起浏览器打印对话框（用户选择"另存为 PDF"）
 * - print_html：下载自带打印样式的 .html 文件，便于归档或换机器打印
 */
export function exportReport(
  report: HealthReportModel,
  options: ReportExportOptions,
): ReportExportResult {
  switch (options.format) {
    case "markdown":
      return exportReportMarkdown(report, options);
    case "pdf":
      return exportReportPrint(report, { ...options, format: "pdf" });
    case "print_html":
      return downloadReportPrintHtml(report, options);
    default: {
      // 穷尽检查：新增 ReportFormat 而忘记处理时在此报错
      const exhaustive: never = options.format;
      throw new Error(`不支持的报告导出格式：${String(exhaustive)}`);
    }
  }
}

/** 预览用渲染：在页面内展示报告内容时调用，不触发下载 */
export function renderReportForPreview(
  report: HealthReportModel,
  options: ReportExportOptions,
): string {
  return options.format === "markdown"
    ? renderReportMarkdown(report, options)
    : renderReportPrintHtml(report, options);
}
