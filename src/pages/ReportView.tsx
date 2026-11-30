import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  HealthReportModel,
  MetricDomain,
  MetricId,
  ReportExportOptions,
  ReportFormat,
  ReportSectionUnion,
  SupplierMetricSnapshot,
} from "@/types";
import {
  ALL_METRIC_IDS,
  DOMAIN_LABELS,
  getMetricIdsByDomain,
} from "@/adapters";
import { ReportConfigPanel } from "@/components/report/ReportConfigPanel";
import type {
  MetricBulkMode,
  ReportSelectionCatalog,
  ReportSelectionGroup,
  ReportSelectionItem,
} from "@/components/report/ReportConfigPanel";
import { ReportPreview } from "@/components/report/ReportPreview";
import { exportReport } from "@/utils/report";

/**
 * 体检报告视图：导出内容配置 + A4 所见即所得预览。
 *
 * 分层约束（SPEC.md）：
 * 1. 报告模型由 utils/report.buildReport 生成，本页只做「选择」与「渲染」，
 *    不新增任何数值计算——筛选章节/指标是数组过滤，不改变任何已算好的数字；
 * 2. 预览、PDF、Markdown 三者消费**同一份**派生模型（derivedReport），
 *    因此勾选结果必然一致，做到"所见即所得、所选即所得"；
 * 3. 改进行动（Action Items）允许运营在页面上编辑文字，编辑结果同时落到
 *    派生模型里，导出的 PDF / Markdown 与预览完全一致；
 * 4. 演示数据标记由 <DemoDataTag /> 与报告水印承担，页面内不写字面量。
 */

/** 未勾选任何指标时的拦截文案（导出前必须给出友好提示） */
const GUARD_NO_METRICS = "当前未选择任何指标，请至少勾选 1 项后再导出";
/** 未勾选任何正文章节时的拦截文案 */
const GUARD_NO_SECTIONS = "当前未选择任何报告章节，请至少勾选 1 个章节后再导出";

/** 封面不进正文，章节计数时排除 */
const NON_BODY_SECTION_IDS = new Set<string>(["cover"]);
/** 附录章节单独成组，不与正文章节混排 */
const APPENDIX_SECTION_IDS = new Set<string>([
  "metric_definitions_appendix",
  "data_provenance_appendix",
]);
/** 仅内部可见的附录：对外复盘版本一律隐藏 */
const INTERNAL_ONLY_SECTION_IDS = new Set<string>(["data_provenance_appendix"]);

/** 不参与打分的诊断型指标提示文案 */
const DIAGNOSTIC_METRIC_HINT = "不参与打分（诊断型）";

const DEFAULT_EXPORT_OPTIONS: ReportExportOptions = {
  format: "pdf",
  includeDefinitionsAppendix: true,
  includeProvenanceAppendix: false,
  externalAudience: false,
  pageSize: "a4",
};

export interface ReportViewProps {
  /** 统一快照：指标口径目录（catalog）从这里读 */
  snapshot: SupplierMetricSnapshot;
  /** 由页面层构建的基础报告模型（未应用勾选） */
  report: HealthReportModel;
  className?: string;
}

export function ReportView({ snapshot, report, className }: ReportViewProps) {
  const [excludedSectionIds, setExcludedSectionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [excludedMetricIds, setExcludedMetricIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [actionEdits, setActionEdits] = useState<Record<string, string>>({});
  const [exportOptions, setExportOptions] = useState<ReportExportOptions>(
    DEFAULT_EXPORT_OPTIONS,
  );
  const [exporting, setExporting] = useState(false);
  const exportTimerRef = useRef<number | null>(null);

  // 提到组件顶层：指标口径目录只依赖 metrics，快照其余部分变化时不重建 catalog
  const { metrics } = snapshot;

  useEffect(
    () => () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    },
    [],
  );

  /** 仍被勾选的指标 ID（顺序沿用 ALL_METRIC_IDS，保证派生结果稳定） */
  const selectedMetricIds = useMemo(
    () =>
      new Set<MetricId>(
        ALL_METRIC_IDS.filter((id) => !excludedMetricIds.has(id)),
      ),
    [excludedMetricIds],
  );

  /** 勾选指标的口径代码，用于同步过滤口径附录 */
  const selectedMetricCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const id of selectedMetricIds) {
      codes.add(metrics[id].definition.code);
    }
    return codes;
  }, [selectedMetricIds, metrics]);

  /**
   * 派生报告模型：预览与导出共用的唯一真源。
   * 只做「过滤 + 文案替换」，不改写任何数值与结论。
   */
  const derivedReport = useMemo<HealthReportModel>(() => {
    const sections: ReportSectionUnion[] = report.sections.map((section) =>
      applySelection(section, {
        included: !excludedSectionIds.has(section.id),
        selectedMetricIds,
        selectedMetricCodes,
        actionEdits,
      }),
    );

    return { ...report, sections };
  }, [
    report,
    excludedSectionIds,
    selectedMetricIds,
    selectedMetricCodes,
    actionEdits,
  ]);

  /** 配置面板目录：章节分正文/附录两组，指标按域分组 */
  const catalog = useMemo<ReportSelectionCatalog>(() => {
    const bodySections: ReportSelectionItem[] = [];
    const appendixSections: ReportSelectionItem[] = [];

    for (const section of report.sections) {
      const item: ReportSelectionItem = {
        id: section.id,
        label: section.title,
        checked: !excludedSectionIds.has(section.id),
        internalOnly: INTERNAL_ONLY_SECTION_IDS.has(section.id),
      };

      if (APPENDIX_SECTION_IDS.has(section.id)) {
        appendixSections.push(item);
      } else if (!NON_BODY_SECTION_IDS.has(section.id)) {
        bodySections.push(item);
      }
    }

    const metricGroups: ReportSelectionGroup[] = [];
    for (const domain of Object.keys(DOMAIN_LABELS) as MetricDomain[]) {
      const ids = getMetricIdsByDomain(domain);
      if (ids.length === 0) continue;

      metricGroups.push({
        id: domain,
        label: DOMAIN_LABELS[domain],
        items: ids.map((id) => {
          const { definition } = metrics[id];
          const diagnostic = definition.scored === false;

          return {
            id,
            label: definition.name,
            code: definition.code,
            checked: !excludedMetricIds.has(id),
            internalOnly: diagnostic,
            hint: diagnostic ? DIAGNOSTIC_METRIC_HINT : undefined,
          };
        }),
      });
    }

    return { bodySections, appendixSections, metricGroups };
  }, [report.sections, metrics, excludedSectionIds, excludedMetricIds]);

  const selectedBodySectionCount = useMemo(() => {
    let count = 0;
    for (const section of report.sections) {
      if (NON_BODY_SECTION_IDS.has(section.id)) continue;
      if (excludedSectionIds.has(section.id)) continue;
      count += 1;
    }
    return count;
  }, [report.sections, excludedSectionIds]);

  const guardMessage =
    selectedMetricIds.size === 0
      ? GUARD_NO_METRICS
      : selectedBodySectionCount === 0
        ? GUARD_NO_SECTIONS
        : null;

  const patchExcluded = useCallback(
    (previous: Set<string>, id: string, excluded: boolean) => {
      const next = new Set(previous);
      if (excluded) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    },
    [],
  );

  const handleToggleSection = useCallback(
    (sectionId: string, included: boolean) => {
      setExcludedSectionIds((previous) =>
        patchExcluded(previous, sectionId, !included),
      );
    },
    [patchExcluded],
  );

  const handleToggleMetric = useCallback(
    (metricId: string, checked: boolean) => {
      setExcludedMetricIds((previous) =>
        patchExcluded(previous, metricId, !checked),
      );
    },
    [patchExcluded],
  );

  const handleBulkMetrics = useCallback((mode: MetricBulkMode) => {
    setExcludedMetricIds((previous) => {
      if (mode === "all") return new Set<string>();
      if (mode === "none") return new Set<string>(ALL_METRIC_IDS);

      const next = new Set<string>();
      for (const id of ALL_METRIC_IDS) {
        if (!previous.has(id)) next.add(id);
      }
      return next;
    });
  }, []);

  /** 一键隐藏"仅内部 / 待排查"项：数据溯源附录 + 诊断型指标 */
  const handleHideInternal = useCallback(() => {
    setExcludedSectionIds((previous) => {
      const next = new Set(previous);
      for (const id of INTERNAL_ONLY_SECTION_IDS) next.add(id);
      return next;
    });
    setExcludedMetricIds((previous) => {
      const next = new Set(previous);
      for (const id of ALL_METRIC_IDS) {
        if (metrics[id].definition.scored === false) next.add(id);
      }
      return next;
    });
    setExportOptions((previous) => ({
      ...previous,
      includeProvenanceAppendix: false,
    }));
  }, [metrics]);

  const handleActionEdit = useCallback((actionId: string, text: string) => {
    setActionEdits((previous) => ({ ...previous, [actionId]: text }));
  }, []);

  const handleExport = useCallback(
    (format: ReportFormat) => {
      if (guardMessage) return;

      setExporting(true);
      try {
        exportReport(derivedReport, {
          ...exportOptions,
          format,
          // 含演示数据时水印不可被关闭，避免对外复盘误用
          forceDemoWatermark: derivedReport.meta.containsDemoData,
        });
      } catch (error) {
        console.error("报告导出失败：", error);
      }

      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        setExporting(false);
      }, 400);
    },
    [derivedReport, exportOptions, guardMessage],
  );

  const handlePreviewExport = useCallback(
    (options: ReportExportOptions) => handleExport(options.format),
    [handleExport],
  );

  return (
    <div
      className={`flex flex-col gap-4 lg:flex-row lg:items-start ${className ?? ""}`.trim()}
    >
      <ReportConfigPanel
        className="lg:sticky lg:top-4"
        catalog={catalog}
        exportOptions={exportOptions}
        onExportOptionsChange={setExportOptions}
        onToggleSection={handleToggleSection}
        onToggleMetric={handleToggleMetric}
        onBulkMetrics={handleBulkMetrics}
        onHideInternal={handleHideInternal}
        onExport={handleExport}
        guardMessage={guardMessage}
        exporting={exporting}
      />

      <div className="min-w-0 flex-1">
        <ReportPreview
          report={derivedReport}
          exportOptions={exportOptions}
          onExportOptionsChange={setExportOptions}
          onToggleSection={handleToggleSection}
          onExport={handlePreviewExport}
          actionEdits={actionEdits}
          onActionEdit={handleActionEdit}
          exporting={exporting}
        />
      </div>
    </div>
  );
}

/** applySelection 的选择上下文 */
interface SelectionContext {
  included: boolean;
  selectedMetricIds: Set<MetricId>;
  selectedMetricCodes: Set<string>;
  actionEdits: Record<string, string>;
}

/**
 * 按勾选结果派生单个章节。
 *
 * 用 `switch (section.id)` 收窄 payload 类型，不使用 `as` 断言（SPEC.md）；
 * 只有承载指标明细的章节需要过滤，其余章节原样保留。
 */
function applySelection(
  section: ReportSectionUnion,
  context: SelectionContext,
): ReportSectionUnion {
  const { included, selectedMetricIds, selectedMetricCodes, actionEdits } =
    context;

  switch (section.id) {
    case "kpi_overview": {
      const { cards, metricTable } = section.payload;

      return {
        ...section,
        included,
        payload: {
          cards: cards.filter((card) => selectedMetricIds.has(card.metric.id)),
          metricTable: metricTable.filter((metric) =>
            selectedMetricIds.has(metric.id),
          ),
        },
      };
    }

    case "trend_analysis":
      return {
        ...section,
        included,
        payload: {
          series: section.payload.series.filter((series) =>
            selectedMetricIds.has(series.metricId),
          ),
          annotations: section.payload.annotations.filter((note) =>
            selectedMetricIds.has(note.seriesMetricId),
          ),
        },
      };

    case "metric_definitions_appendix":
      return {
        ...section,
        included,
        payload: {
          definitions: section.payload.definitions.filter((definition) =>
            selectedMetricCodes.has(definition.code),
          ),
        },
      };

    case "improvement_actions":
      return {
        ...section,
        included,
        payload: {
          ...section.payload,
          actions: section.payload.actions.map((action) => {
            const edited = actionEdits[action.id];
            return edited === undefined
              ? action
              : { ...action, action: edited };
          }),
        },
      };

    default:
      return { ...section, included };
  }
}

export default ReportView;
