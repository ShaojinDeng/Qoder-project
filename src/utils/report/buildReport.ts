import type {
  AdaptedDataset,
  HealthReportModel,
  MetricDefinition,
  ReportSectionUnion,
  SupplierMetricSnapshot,
  SupplierQuery,
} from "@/types";
import {
  APP_NAME,
  APP_VERSION,
  REPORT_TEMPLATE_VERSION,
} from "@/constants/app";
import { isDemoOrigin, DEMO_WATERMARK_TEXT } from "@/adapters";
import { buildReportFileName } from "@/utils/format";
import { resolveVerdict } from "./verdict";
import { buildReportSections } from "./sections";

/**
 * 《供应商体检报告》构建入口。
 *
 * 硬规范（SPEC.md）：
 * 1. 报告层零计算——所有数字直接取自 SupplierMetricSnapshot，
 *    本文件只做选择、排序、措辞映射与结构组装；
 * 2. 报告必须可复现：meta 完整记录查询参数、口径版本、数据来源、生成时间；
 * 3. 含演示数据时，封面与每个受影响章节都带 [演示数据] 标记。
 */

export interface BuildReportInput {
  snapshot: SupplierMetricSnapshot;
  query: SupplierQuery;
  /** 适配层原始结果，用于数据溯源附录 */
  dataset?: AdaptedDataset;
  generatedAt: string;
  generatedBy?: string;
  distribution?: string;
}

/** 构建报告模型 */
export function buildReport(input: BuildReportInput): HealthReportModel {
  const { snapshot, query, dataset, generatedAt } = input;
  const { supplier, healthScore } = snapshot;

  const containsDemoData =
    isDemoOrigin(snapshot.origin) ||
    Object.values(snapshot.metrics).some((m) => isDemoOrigin(m.origin));

  const verdict = resolveVerdict(
    healthScore.totalScore,
    healthScore.level !== "no_data",
  );

  const meta = {
    id: buildReportId(supplier.code, query.window.start, query.window.end),
    title: `供应商体检报告 - ${supplier.name}（${supplier.code}）`,
    templateVersion: REPORT_TEMPLATE_VERSION,
    generatedAt,
    ...(input.generatedBy ? { generatedBy: input.generatedBy } : {}),
    generator: `${APP_NAME}@${APP_VERSION}`,
    window: query.window,
    query,
    origin: snapshot.origin,
    containsDemoData,
    ...(input.distribution ? { distribution: input.distribution } : {}),
    disclaimer: containsDemoData
      ? DEMO_WATERMARK_TEXT
      : "本报告数字由系统按既定口径自动计算，如需对外引用请附带口径附录。",
  };

  const sections = buildReportSections({
    snapshot,
    dataset,
    meta,
    verdict,
  });

  return {
    meta,
    sections,
    verdict,
    totalScore: healthScore.totalScore,
  };
}

/** 报告 ID：供应商编码 + 窗口，保证同一查询可覆盖式复现 */
export function buildReportId(
  supplierCode: string,
  start: string,
  end: string,
): string {
  return `SHC-${supplierCode}-${start}-${end}`;
}

/** 报告默认文件名 */
export function defaultReportFileName(
  report: HealthReportModel,
  extension: string,
): string {
  return buildReportFileName(
    report.meta.query.supplierCode,
    report.meta.window.start,
    report.meta.window.end,
    extension,
  );
}

/** 汇总报告引用到的全部口径（附录用，按 code 去重） */
export function collectDefinitions(
  sections: ReportSectionUnion[],
): MetricDefinition[] {
  const seen = new Map<string, MetricDefinition>();

  for (const section of sections) {
    for (const definition of section.referencedDefinitions) {
      if (!seen.has(definition.code)) seen.set(definition.code, definition);
    }
  }

  return [...seen.values()].sort((a, b) =>
    a.domain === b.domain
      ? a.code.localeCompare(b.code)
      : a.domain.localeCompare(b.domain),
  );
}

/** 报告包含的章节 ID 列表（导出前给用户勾选） */
export function listSectionIds(
  report: HealthReportModel,
): ReportSectionUnion["id"][] {
  return report.sections.map((s) => s.id);
}

/** 按用户勾选过滤章节（导出前允许删减附录等非必要章节） */
export function selectSections(
  report: HealthReportModel,
  includedIds: ReportSectionUnion["id"][],
): HealthReportModel {
  const allowed = new Set(includedIds);
  return {
    ...report,
    sections: report.sections.filter((s) => allowed.has(s.id)),
  };
}
