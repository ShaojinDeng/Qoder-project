import { useState } from "react";
import { ChevronDown, ChevronUp, Star } from "lucide-react";
import type { ErrorDistributionModel } from "@/types";
import {
  FAILURE_STAGE_LABELS,
  NO_DATA_TEXT,
  OWNERSHIP_LABELS,
  formatCount,
  formatPercent,
} from "@/utils/format";

/**
 * 质量错误分布表（帕累托）。
 *
 * 分层约束（SPEC.md）：
 * - 行已按次数降序排好，占比 / 累计占比由 utils/aggregate.computeErrorDistribution 计算，
 *   组件不得重新求和或重算百分比；
 * - 帕累托主因的判定依据是 distribution.paretoCutCount，
 *   组件不要用"前三行"之类的写死规则来标星；
 * - 责任归属（ownership）缺失时渲染 NO_DATA_TEXT，不得猜测填"供应商"。
 */

export interface ErrorDistributionTableProps {
  distribution: ErrorDistributionModel;
  /** 展示行数上限，超出折叠 */
  maxRows?: number;
  /** 点击某错误分类下钻到明细单据 */
  onRowSelect?: (errorCode: string) => void;
  className?: string;
}

/** 归属方标签的克制配色：只做视觉区分，不承载判定逻辑 */
const OWNERSHIP_CHIP_CLASS: Record<string, string> = {
  supplier: "border-status-watch/40 bg-status-watch/10 text-status-watch",
  platform: "border-action-300 bg-action-50 text-action-700",
  pending: "border-border-strong bg-surface-sunken text-text-muted",
};

const TH_CLASS =
  "border-b border-border bg-surface-muted px-3 py-2 text-left text-xs font-semibold whitespace-nowrap text-text-muted";
const TD_CLASS = "border-b border-border px-3 py-2 align-top text-text";
const TD_NUM = `${TD_CLASS} text-right tabular-nums whitespace-nowrap`;

export function ErrorDistributionTable({
  distribution,
  maxRows,
  onRowSelect,
  className,
}: ErrorDistributionTableProps) {
  const [expanded, setExpanded] = useState(false);

  if (distribution.rows.length === 0) {
    return (
      <p
        className={`rounded-card border border-dashed border-border-strong bg-surface-muted px-4 py-6 text-center text-sm text-text-subtle ${className ?? ""}`.trim()}
      >
        统计窗口内无失败与不准原因记录（{NO_DATA_TEXT}）
      </p>
    );
  }

  const collapsed = maxRows !== undefined && distribution.rows.length > maxRows;
  const visibleRows =
    collapsed && !expanded
      ? distribution.rows.slice(0, maxRows)
      : distribution.rows;
  const hiddenCount = distribution.rows.length - visibleRows.length;

  return (
    <div className={className}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={TH_CLASS}>阶段</th>
              <th className={TH_CLASS}>原因分类</th>
              <th className={`${TH_CLASS} text-right`}>数量</th>
              <th className={`${TH_CLASS} text-right`}>占比</th>
              <th className={`${TH_CLASS} text-right`}>累计占比</th>
              <th className={`${TH_CLASS} text-right`}>影响会话</th>
              <th className={`${TH_CLASS} text-right`}>平均处置</th>
              <th className={TH_CLASS}>归属方</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, index) => {
              // 主因判定只依据 utils 给出的帕累托切点，不用"前三行"之类写死规则
              const isMainCause = index < distribution.paretoCutCount;
              const key = `${row.stage ?? "unknown"}::${row.code}`;

              return (
                <tr
                  key={key}
                  className={
                    isMainCause ? "bg-surface-muted" : "hover:bg-surface-muted"
                  }
                >
                  <td
                    className={`${TD_CLASS} whitespace-nowrap text-xs text-text-muted`}
                  >
                    {row.stage ? FAILURE_STAGE_LABELS[row.stage] : NO_DATA_TEXT}
                  </td>
                  <td className={`${TD_CLASS} min-w-[16rem]`}>
                    <span className="flex items-center gap-1.5">
                      {isMainCause ? (
                        <Star
                          className="size-3.5 shrink-0 fill-status-risk text-status-risk"
                          aria-hidden="true"
                        />
                      ) : null}
                      <button
                        type="button"
                        disabled={!onRowSelect}
                        onClick={() => onRowSelect?.(row.code)}
                        className={
                          onRowSelect
                            ? "text-left font-medium text-text underline-offset-2 hover:text-action-600 hover:underline"
                            : "text-left font-medium text-text"
                        }
                      >
                        {row.label}
                      </button>
                      {isMainCause ? (
                        <span className="shrink-0 rounded-control border border-status-risk/40 px-1 text-[10px] font-semibold leading-4 text-status-risk">
                          帕累托主因
                        </span>
                      ) : null}
                    </span>
                    <code className="mt-0.5 block font-mono text-[11px] text-text-subtle">
                      {row.stage ? `${row.stage}::` : ""}
                      {row.code}
                    </code>
                  </td>
                  <td className={TD_NUM}>{formatCount(row.count)}</td>
                  <td className={TD_NUM}>{formatPercent(row.share)}</td>
                  <td
                    className={`${TD_NUM} ${isMainCause ? "font-semibold" : ""}`}
                  >
                    {formatPercent(row.cumulativeShare)}
                  </td>
                  <td className={TD_NUM}>
                    {row.affectedSessions === undefined
                      ? NO_DATA_TEXT
                      : formatCount(row.affectedSessions)}
                  </td>
                  <td className={TD_NUM}>
                    {row.avgResolutionHours === undefined ||
                    row.avgResolutionHours === null
                      ? NO_DATA_TEXT
                      : `${row.avgResolutionHours} h`}
                  </td>
                  <td className={TD_CLASS}>
                    {row.ownershipParty ? (
                      <span
                        className={`inline-flex whitespace-nowrap rounded-control border px-1.5 py-0.5 text-[11px] font-semibold ${OWNERSHIP_CHIP_CLASS[row.ownershipParty] ?? OWNERSHIP_CHIP_CLASS.pending}`}
                      >
                        {OWNERSHIP_LABELS[row.ownershipParty]}
                      </span>
                    ) : (
                      <span className="text-text-subtle">{NO_DATA_TEXT}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-text-subtle">
          共 {formatCount(distribution.totalCount)} 条失败与不准事件 ·{" "}
          <span className="inline-flex items-center gap-1">
            <Star
              className="size-3 fill-status-risk text-status-risk"
              aria-hidden="true"
            />
            帕累托主因 {distribution.paretoCutCount} 类（累计占比阈值{" "}
            {formatPercent(distribution.paretoThreshold, 0)}）
          </span>
        </p>

        {collapsed ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-control border border-border px-2 py-1 text-xs font-semibold text-text-muted transition-colors hover:border-action-500 hover:text-action-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden="true" />
                收起
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden="true" />
                展开全部（余 {hiddenCount} 类）
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default ErrorDistributionTable;
