import { CheckSquare, EyeOff, FileDown, Printer, Square } from "lucide-react";
import type { ReportExportOptions, ReportFormat } from "@/types";

/**
 * 导出内容配置面板：勾选报告章节与指标范围。
 *
 * 分层约束（SPEC.md）：
 * - 面板只渲染页面层算好的目录（catalog）与回调，自身不做任何筛选计算；
 * - 勾选结果由页面层落到报告模型上，预览与导出共用同一份模型（所见即所得）；
 * - 面板整体带 `.no-print`，打印/PDF 输出里不出现任何勾选框与按钮。
 */

/** 一个可勾选项（章节或指标） */
export interface ReportSelectionItem {
  /** 稳定 ID：章节 ID 或指标 ID */
  id: string;
  /** 中文名 */
  label: string;
  /** 指标代码（章节无此项） */
  code?: string;
  /** 是否已勾选 */
  checked: boolean;
  /** 仅内部可见项（数据溯源、待排查口径等） */
  internalOnly?: boolean;
  /** 右侧补充说明，如"不参与打分" */
  hint?: string;
}

/** 指标分组 */
export interface ReportSelectionGroup {
  id: string;
  label: string;
  items: ReportSelectionItem[];
}

/** 面板所需的完整目录（由页面层从报告模型派生） */
export interface ReportSelectionCatalog {
  bodySections: ReportSelectionItem[];
  appendixSections: ReportSelectionItem[];
  metricGroups: ReportSelectionGroup[];
}

/** 批量勾选模式 */
export type MetricBulkMode = "all" | "none" | "invert";

export interface ReportConfigPanelProps {
  catalog: ReportSelectionCatalog;
  exportOptions: ReportExportOptions;
  onExportOptionsChange: (next: ReportExportOptions) => void;
  onToggleSection: (sectionId: string, included: boolean) => void;
  onToggleMetric: (metricId: string, checked: boolean) => void;
  onBulkMetrics: (mode: MetricBulkMode) => void;
  /** 一键隐藏"仅内部/待排查"类项 */
  onHideInternal: () => void;
  onExport: (format: ReportFormat) => void;
  /** 导出被拦截时的提示文案（如未勾选任何指标） */
  guardMessage?: string | null;
  exporting?: boolean;
  className?: string;
}

const GROUP_CLASS = "border-b border-border px-3.5 py-3 last:border-b-0";
const GROUP_TITLE_CLASS =
  "mb-2 text-[11px] font-semibold uppercase text-text-subtle";

export function ReportConfigPanel({
  catalog,
  exportOptions,
  onExportOptionsChange,
  onToggleSection,
  onToggleMetric,
  onBulkMetrics,
  onHideInternal,
  onExport,
  guardMessage,
  exporting = false,
  className,
}: ReportConfigPanelProps) {
  const patch = (next: Partial<ReportExportOptions>) =>
    onExportOptionsChange({ ...exportOptions, ...next });

  const blocked = Boolean(guardMessage);

  return (
    <aside
      className={`no-print flex w-full flex-col overflow-hidden rounded-card border border-border bg-surface lg:w-80 lg:shrink-0 ${className ?? ""}`.trim()}
      aria-label="导出内容配置"
    >
      <header className="flex items-center gap-2 border-b border-border bg-surface-muted px-3.5 py-2.5">
        <CheckSquare className="size-4 text-action-600" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-text">导出内容配置</h2>
      </header>

      <div className="max-h-[calc(100vh-16rem)] overflow-y-auto lg:max-h-none lg:flex-1">
        <section className={GROUP_CLASS}>
          <p className={GROUP_TITLE_CLASS}>报告章节</p>
          <ul className="space-y-1.5">
            {catalog.bodySections.map((item) => (
              <SelectionRow
                key={item.id}
                item={item}
                onChange={(checked) => onToggleSection(item.id, checked)}
              />
            ))}
          </ul>
        </section>

        <section className={GROUP_CLASS}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className={`${GROUP_TITLE_CLASS} mb-0`}>指标范围</p>
            <span className="flex items-center gap-1">
              <BulkButton
                icon={CheckSquare}
                label="全选"
                onClick={() => onBulkMetrics("all")}
              />
              <BulkButton
                icon={Square}
                label="全不选"
                onClick={() => onBulkMetrics("none")}
              />
              <BulkButton
                icon={EyeOff}
                label="反选"
                onClick={() => onBulkMetrics("invert")}
              />
            </span>
          </div>

          <div className="space-y-2.5">
            {catalog.metricGroups.map((group) => (
              <div key={group.id}>
                <p className="mb-1 text-[11px] font-semibold text-text-muted">
                  {group.label}
                </p>
                <ul className="space-y-1">
                  {group.items.map((item) => (
                    <SelectionRow
                      key={item.id}
                      item={item}
                      compact
                      onChange={(checked) => onToggleMetric(item.id, checked)}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={onHideInternal}
            className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-control border border-border px-2 py-1.5 text-xs font-semibold text-text-muted transition-colors hover:border-action-500 hover:text-action-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
          >
            <EyeOff className="size-3.5" aria-hidden="true" />
            一键隐藏仅内部 / 待排查项
          </button>
        </section>

        <section className={GROUP_CLASS}>
          <p className={GROUP_TITLE_CLASS}>附录与版本</p>
          <ul className="space-y-1.5">
            {catalog.appendixSections.map((item) => (
              <SelectionRow
                key={item.id}
                item={item}
                hint={
                  item.id === "data_provenance_appendix" &&
                  exportOptions.externalAudience
                    ? "对外版本已自动隐藏"
                    : item.hint
                }
                onChange={(checked) => onToggleSection(item.id, checked)}
              />
            ))}
          </ul>

          <div className="mt-2.5 space-y-1.5 border-t border-border pt-2.5">
            <ToggleRow
              label="对外复盘版本（隐藏内部负责人）"
              checked={exportOptions.externalAudience ?? false}
              onChange={(checked) => patch({ externalAudience: checked })}
            />
            <ToggleRow
              label="导出口径附录"
              checked={exportOptions.includeDefinitionsAppendix ?? true}
              onChange={(checked) =>
                patch({ includeDefinitionsAppendix: checked })
              }
            />

            <label className="flex items-center justify-between gap-2 text-xs text-text-muted">
              <span>纸张</span>
              <select
                className="h-7 rounded-control border border-border-strong bg-surface px-1.5 text-xs text-text focus:border-action-500 focus:outline-none"
                value={exportOptions.pageSize ?? "a4"}
                onChange={(event) =>
                  patch({
                    pageSize: event.target.value === "letter" ? "letter" : "a4",
                  })
                }
              >
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
              </select>
            </label>
          </div>
        </section>
      </div>

      <footer className="border-t border-border bg-surface-muted px-3.5 py-3">
        {guardMessage ? (
          <p className="mb-2 rounded-control border border-status-watch/50 bg-status-watch/10 px-2 py-1.5 text-xs text-status-watch">
            {guardMessage}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={blocked || exporting}
            onClick={() => onExport("pdf")}
            className="btn-primary h-8 px-3.5 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
          >
            <Printer className="size-3.5" aria-hidden="true" />
            {exporting ? "处理中" : "导出 PDF"}
          </button>
          <button
            type="button"
            disabled={blocked || exporting}
            onClick={() => onExport("markdown")}
            className="btn-secondary h-8 px-3.5 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
          >
            <FileDown className="size-3.5" aria-hidden="true" />
            Markdown
          </button>
        </div>
      </footer>
    </aside>
  );
}

/** 单个勾选项 */
function SelectionRow({
  item,
  onChange,
  compact = false,
  hint,
}: {
  item: ReportSelectionItem;
  onChange: (checked: boolean) => void;
  compact?: boolean;
  hint?: string;
}) {
  const text = hint ?? item.hint;

  return (
    <li>
      <label
        className={`flex cursor-pointer items-start gap-2 rounded-control px-1 py-0.5 hover:bg-surface-muted ${compact ? "text-xs" : "text-xs"}`.trim()}
      >
        <input
          type="checkbox"
          className="mt-0.5 size-3.5 shrink-0 rounded-control border-border-strong text-action-600 focus:ring-action-300"
          checked={item.checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-text">{item.label}</span>
          {item.code ? (
            <code className="block truncate font-mono text-[10px] text-text-subtle">
              {item.code}
            </code>
          ) : null}
          {text ? (
            <span className="mt-0.5 block text-[10px] leading-tight text-text-subtle">
              {text}
            </span>
          ) : null}
        </span>
        {item.internalOnly ? (
          <span className="mt-0.5 shrink-0 rounded-control border border-border-strong bg-surface-sunken px-1 text-[10px] font-semibold leading-4 text-text-subtle">
            内部
          </span>
        ) : null}
      </label>
    </li>
  );
}

/** 工具条上的小按钮：图标 + 文字（勾选语义无法只靠图标表达） */
function BulkButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof CheckSquare;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className="inline-flex h-6 items-center gap-1 rounded-control border border-border bg-surface px-1.5 text-[11px] font-semibold text-text-muted transition-colors hover:border-action-500 hover:text-action-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
    >
      <Icon className="size-3" aria-hidden="true" />
      {label}
    </button>
  );
}

/** 开关行 */
function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-text-muted">
      <span className="min-w-0">{label}</span>
      <input
        type="checkbox"
        className="size-3.5 shrink-0 rounded-control border-border-strong text-action-600 focus:ring-action-300"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export default ReportConfigPanel;
