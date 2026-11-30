import type {
  HealthReportModel,
  ReportExportOptions,
  ReportSectionId,
} from "@/types";
import { DEMO_WATERMARK_TEXT } from "@/adapters";
import { NO_DATA_TEXT, VERDICT_LABELS } from "@/utils/format";
import {
  GRANULARITY_LABELS,
  PRESET_LABELS,
  windowDays,
  windowLabel,
} from "@/utils/time";
import { DemoDataTag } from "@/components/common/DemoDataTag";
import { ReportSectionShell } from "./ReportSections";
import { MetaItem } from "./reportPrimitives";

/**
 * 《供应商体检报告》所见即所得预览（A4 文档质感）。
 *
 * 分层约束（SPEC.md）：
 * - 报告模型由 utils/report.buildReport 生成，本组件只渲染 HealthReportModel，
 *   不得在预览层重新算分或改写结论文案；
 * - 章节与指标的勾选由页面层落到同一份派生模型上，预览、PDF、Markdown
 *   三者消费完全相同的对象，因此"所见即所得、所选即所得"；
 * - 章节可见性规则与 utils/report 的导出渲染器保持一致
 *   （跳过 cover、按附录开关与对外版本过滤），避免预览与导出不一致；
 * - meta.containsDemoData 为 true 时水印始终显示（force），
 *   即使用户勾选了 externalAudience 也不得隐藏。
 *
 * 具体章节版式见 ReportSections.tsx，共享排版原语见 reportPrimitives.tsx。
 */

export interface ReportPreviewProps {
  report: HealthReportModel;
  /** 当前导出选项（格式、附录开关、对外版本） */
  exportOptions: ReportExportOptions;
  onExportOptionsChange: (next: ReportExportOptions) => void;
  /** 勾选/取消章节（由配置面板承担，此处保留以维持既有 props 契约） */
  onToggleSection?: (sectionId: ReportSectionId, included: boolean) => void;
  /** 触发导出，由页面层调 utils/report.exportReport */
  onExport: (options: ReportExportOptions) => void;
  /** 运营人员对改进行动文案的在线编辑结果，按 action.id 索引 */
  actionEdits?: Record<string, string>;
  onActionEdit?: (actionId: string, text: string) => void;
  /** 导出中状态 */
  exporting?: boolean;
  className?: string;
}

export function ReportPreview({
  report,
  exportOptions,
  actionEdits,
  onActionEdit,
  className,
}: ReportPreviewProps) {
  const external = exportOptions.externalAudience ?? false;
  const includeDefinitions = exportOptions.includeDefinitionsAppendix ?? true;
  const includeProvenance = exportOptions.includeProvenanceAppendix ?? false;

  // 与 utils/report 导出渲染器同一套可见性规则，保证预览与导出一致
  const visibleSections = report.sections.filter((section) => {
    if (!section.included) return false;
    if (section.id === "cover") return false;
    if (section.id === "metric_definitions_appendix") return includeDefinitions;
    if (section.id === "data_provenance_appendix") {
      return !external && includeProvenance;
    }
    return true;
  });

  return (
    <article
      className={`report-page ${className ?? ""}`.trim()}
      aria-label="供应商体检报告预览"
    >
      <header className="border-b border-border-strong pb-4">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
          <h1 className="text-[19px] font-semibold leading-tight tracking-normal text-text">
            {report.meta.title}
          </h1>
          <DemoDataTag
            force={report.meta.containsDemoData}
            origin={report.meta.origin}
          />
        </div>

        {report.meta.containsDemoData ? (
          <p className="mt-2 rounded-control border border-demo-flag/60 bg-demo-flag/10 px-2.5 py-1.5 text-[11px] font-medium text-demo-flag">
            {report.meta.disclaimer?.trim()
              ? report.meta.disclaimer
              : DEMO_WATERMARK_TEXT}
          </p>
        ) : null}

        <dl className="mt-3 grid grid-cols-2 gap-x-5 gap-y-1 text-[11.5px] sm:grid-cols-3">
          <MetaItem label="供应商" value={coverSupplierText(report)} />
          <MetaItem
            label="统计窗口"
            value={`${windowLabel(report.meta.window)}（${windowDays(report.meta.window)} 天）`}
          />
          <MetaItem
            label="窗口口径"
            value={`${PRESET_LABELS[report.meta.window.preset]} / ${GRANULARITY_LABELS[report.meta.window.granularity]}`}
          />
          <MetaItem
            label="综合得分"
            value={`${report.totalScore} / 100`}
            valueClass="font-semibold tabular-nums"
          />
          <MetaItem
            label="体检结论"
            value={VERDICT_LABELS[report.verdict]}
            valueClass="font-semibold"
          />
          <MetaItem label="报告编号" value={report.meta.id} mono />
          <MetaItem label="生成时间" value={report.meta.generatedAt} mono />
          <MetaItem label="模板版本" value={report.meta.templateVersion} mono />
          <MetaItem
            label="口径版本"
            value={report.meta.origin.schemaVersion}
            mono
          />
          {external ? null : (
            <>
              <MetaItem label="生成工具" value={report.meta.generator} mono />
              {report.meta.generatedBy ? (
                <MetaItem label="生成人" value={report.meta.generatedBy} />
              ) : null}
              {report.meta.distribution ? (
                <MetaItem label="分发范围" value={report.meta.distribution} />
              ) : null}
            </>
          )}
        </dl>

        {report.meta.disclaimer && !report.meta.containsDemoData ? (
          <p className="mt-2.5 text-[11px] leading-relaxed text-text-subtle">
            {report.meta.disclaimer}
          </p>
        ) : null}
      </header>

      {visibleSections.length === 0 ? (
        <p className="mt-6 rounded-control border border-dashed border-border-strong bg-surface-muted px-3 py-6 text-center text-[12px] text-text-subtle">
          当前未选择任何报告章节，请在左侧「导出内容配置」中勾选后预览。
        </p>
      ) : (
        visibleSections.map((section) => (
          <ReportSectionShell
            key={section.id}
            section={section}
            external={external}
            actionEdits={actionEdits}
            onActionEdit={onActionEdit}
          />
        ))
      )}

      <footer className="mt-6 border-t border-border-strong pt-3 text-[10.5px] leading-relaxed text-text-subtle">
        <p>
          本报告数字由系统按既定口径确定性计算，人工不参与数值加工；
          跨口径版本的分数与比率不可直接比较。
        </p>
        <p className="mt-1 font-mono">
          {report.meta.id} · {report.meta.generator} · {report.meta.generatedAt}
        </p>
      </footer>
    </article>
  );
}

/** 封面章节不进正文，但供应商名要出现在报告头 */
function coverSupplierText(report: HealthReportModel): string {
  for (const section of report.sections) {
    if (section.id === "cover") {
      return `${section.payload.supplierName}（${section.payload.supplierCode}）`;
    }
  }
  return report.meta.query.supplierCode || NO_DATA_TEXT;
}

export default ReportPreview;
