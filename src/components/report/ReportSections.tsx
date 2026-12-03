import type { MetricGroup, ReportSectionUnion } from "@/types";
import { GROUP_META } from "@/adapters";
import {
  ACTION_PARTY_LABELS,
  FAILURE_STAGE_LABELS,
  HEALTH_LABELS,
  HEALTH_TEXT_CLASSES,
  NO_DATA_TEXT,
  OWNERSHIP_LABELS,
  formatCount,
  formatDelta,
  formatDeltaRate,
  formatMetricValue,
  formatPercent,
  formatSampleSize,
} from "@/utils/format";
import { DemoDataTag } from "@/components/common/DemoDataTag";
import { FunnelChart } from "@/components/charts/FunnelChart";
import { TrendChart } from "@/components/charts/TrendChart";
import { ParetoChart } from "@/components/charts/ParetoChart";
import {
  BlockTitle,
  CoverageNote,
  DefinitionBlock,
  EmptyNote,
  SummaryBlock,
} from "./reportPrimitives";
import {
  RISK_LEVEL_LABELS,
  REPORT_HIGHLIGHT_ROW_CLASS,
  REPORT_TABLE_CLASS,
  REPORT_TD_CLASS,
  REPORT_TD_NUM,
  REPORT_TH_CLASS,
} from "./reportTokens";

/**
 * 报告章节渲染器：把 ReportSectionUnion 的 payload 映射为 A4 文档版式。
 *
 * 分层约束（SPEC.md）：
 * - 章节标题、结论文案、数字全部来自 utils/report.buildReport，本文件不做二次加工；
 * - `switch (section.id)` 直接收窄 payload 类型，不使用 `as` 断言；
 * - 每个章节带自己的演示标记（origin.provenance !== "real" 时强制显示）；
 * - 改进行动支持运营人员在线编辑：value 取页面层的 actionEdits，
 *   组件本身不保存业务文案。
 */

export interface ReportSectionShellProps {
  section: ReportSectionUnion;
  /** 对外版本：隐藏内部负责方、打分局限等字段 */
  external: boolean;
  /** 运营人员对改进行动文案的编辑结果，按 action.id 索引 */
  actionEdits?: Record<string, string>;
  onActionEdit?: (actionId: string, text: string) => void;
}

/** KPI 展示分组的固定渲染顺序，与看板一致（技术指标在前） */
const KPI_GROUP_ORDER: MetricGroup[] = ["technical", "business"];

/** 报告章节外壳：标题 + 演示标记 + 正文 + 备注 */
export function ReportSectionShell({
  section,
  external,
  actionEdits,
  onActionEdit,
}: ReportSectionShellProps) {
  const isAppendix =
    section.id === "metric_definitions_appendix" ||
    section.id === "data_provenance_appendix";

  return (
    <section
      className={`mt-5 ${isAppendix ? "print-page-break" : "print-avoid-break"}`.trim()}
    >
      <h2 className="mb-2 flex flex-wrap items-center gap-2 border-b border-border pb-1.5 text-[14px] font-semibold tracking-normal text-text">
        {section.title}
        <DemoDataTag
          force={section.origin.provenance !== "real"}
          origin={section.origin}
          size="sm"
        />
      </h2>

      <ReportSectionBody
        section={section}
        external={external}
        actionEdits={actionEdits}
        onActionEdit={onActionEdit}
      />

      {section.notes && section.notes.length > 0 ? (
        <div className="mt-2 space-y-0.5 border-l-2 border-border-strong pl-2.5 text-[10.5px] leading-relaxed text-text-subtle">
          {section.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** 章节正文分发：id 为判别字段，可直接收窄 payload 类型 */
export function ReportSectionBody({
  section,
  external,
  actionEdits,
  onActionEdit,
}: ReportSectionShellProps) {
  switch (section.id) {
    case "executive_summary": {
      const { verdictLabel, highlights, risks, limitations } = section.payload;

      return (
        <div className="space-y-2.5">
          <p className="text-[12px]">
            <strong className="font-semibold text-text-muted">
              体检结论：
            </strong>
            <span className="font-semibold text-text">{verdictLabel}</span>
          </p>
          <SummaryBlock title="主要表现" points={highlights} />
          <SummaryBlock title="主要风险" points={risks} />
          {limitations.length > 0 ? (
            <div>
              <BlockTitle>数据局限</BlockTitle>
              <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] leading-relaxed text-text-muted">
                {limitations.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      );
    }

    case "health_score": {
      const { healthScore, radar } = section.payload;

      return (
        <div className="space-y-2.5">
          <p className="text-[12px]">
            综合得分{" "}
            <strong className="text-[15px] font-semibold tabular-nums">
              {healthScore.totalScore}
            </strong>{" "}
            / 100，评级{" "}
            <strong
              className={`font-semibold ${HEALTH_TEXT_CLASSES[healthScore.level]}`}
            >
              {HEALTH_LABELS[healthScore.level]}
            </strong>
            。得分口径：{healthScore.definition.formula}
          </p>

          <CoverageNote coverage={healthScore.coverage} />

          <table className={REPORT_TABLE_CLASS}>
            <thead>
              <tr>
                <th className={REPORT_TH_CLASS}>维度</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>得分</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>权重</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>加权贡献</th>
                <th className={REPORT_TH_CLASS}>等级</th>
              </tr>
            </thead>
            <tbody>
              {healthScore.dimensions.map((dimension) => {
                // 与 Markdown / 打印导出同一口径：no_data 维度不按 0 呈现
                const noData = dimension.status === "no_data";

                return (
                  <tr key={dimension.domain}>
                    <td className={REPORT_TD_CLASS}>{dimension.label}</td>
                    <td className={REPORT_TD_NUM}>
                      {noData ? NO_DATA_TEXT : dimension.score}
                    </td>
                    <td className={REPORT_TD_NUM}>
                      {formatPercent(dimension.weight, 0)}
                    </td>
                    <td className={REPORT_TD_NUM}>
                      {noData ? NO_DATA_TEXT : dimension.weightedContribution}
                    </td>
                    <td
                      className={`${REPORT_TD_CLASS} ${HEALTH_TEXT_CLASSES[dimension.status]}`}
                    >
                      {HEALTH_LABELS[dimension.status]}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {radar.length > 0 ? (
            <p className="text-[11px] text-text-subtle">
              雷达视图维度：{radar.map((item) => item.label).join("、")}
            </p>
          ) : null}

          {healthScore.topIssues.length > 0 ? (
            <div>
              <BlockTitle>主要扣分项</BlockTitle>
              <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] leading-relaxed text-text-muted">
                {healthScore.topIssues.map((issue) => (
                  <li key={issue.metricId}>
                    {issue.label}
                    <span className="ml-1.5 tabular-nums text-text-subtle">
                      （影响 {issue.impact} 分）
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {external || !healthScore.definition.caveats ? null : (
            <ul className="list-disc space-y-0.5 pl-4 text-[10.5px] text-text-subtle">
              {healthScore.definition.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          )}
        </div>
      );
    }

    case "kpi_overview": {
      const { cards, metricTable } = section.payload;

      return (
        <div className="space-y-3">
          {cards.length > 0 ? (
            <div className="space-y-3">
              {/* 按展示分组拆两张表，分组文案取自 GROUP_META，不在组件里重算 */}
              {KPI_GROUP_ORDER.map((group) => {
                const groupCards = cards.filter((card) => card.group === group);
                if (groupCards.length === 0) return null;
                const meta = GROUP_META[group];

                return (
                  <div key={group}>
                    <BlockTitle>
                      {meta.label} · 展示权重 {meta.displayWeightLabel}
                    </BlockTitle>
                    <table className={REPORT_TABLE_CLASS}>
                      <thead>
                        <tr>
                          <th className={REPORT_TH_CLASS}>指标</th>
                          <th className={`${REPORT_TH_CLASS} text-right`}>
                            当前值
                          </th>
                          <th className={`${REPORT_TH_CLASS} text-right`}>
                            环比
                          </th>
                          <th className={`${REPORT_TH_CLASS} text-right`}>
                            样本量
                          </th>
                          <th className={REPORT_TH_CLASS}>状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {groupCards.map((card) => {
                          const { metric } = card;
                          const sample = formatSampleSize(
                            metric.sampleSize,
                            metric.definition.thresholds?.minSample,
                          );

                          return (
                            <tr key={metric.id}>
                              <td className={REPORT_TD_CLASS}>
                                {card.title}
                                <code className="ml-1.5 font-mono text-[10px] text-text-subtle">
                                  {metric.definition.code}
                                </code>
                              </td>
                              <td className={`${REPORT_TD_NUM} font-semibold`}>
                                {metric.displayValue}
                              </td>
                              <td className={REPORT_TD_NUM}>
                                {metric.comparison
                                  ? `${formatDelta(metric)}（${formatDeltaRate(metric.comparison.deltaRate)}）`
                                  : NO_DATA_TEXT}
                              </td>
                              <td className={REPORT_TD_NUM}>{sample.text}</td>
                              <td
                                className={`${REPORT_TD_CLASS} ${HEALTH_TEXT_CLASSES[metric.status]}`}
                              >
                                {HEALTH_LABELS[metric.status]}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyNote text="当前未勾选任何核心指标，本节不输出数值。" />
          )}

          {metricTable.length > 0 ? (
            <div>
              <BlockTitle>全部指标明细</BlockTitle>
              <table className={REPORT_TABLE_CLASS}>
                <thead>
                  <tr>
                    <th className={REPORT_TH_CLASS}>域</th>
                    <th className={REPORT_TH_CLASS}>指标</th>
                    <th className={`${REPORT_TH_CLASS} text-right`}>当前值</th>
                    <th className={`${REPORT_TH_CLASS} text-right`}>
                      上一周期
                    </th>
                    <th className={REPORT_TH_CLASS}>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {metricTable.map((metric) => (
                    <tr key={metric.id}>
                      <td className={REPORT_TD_CLASS}>
                        {metric.definition.domain}
                      </td>
                      <td className={REPORT_TD_CLASS}>
                        {metric.definition.name}
                      </td>
                      <td className={REPORT_TD_NUM}>{metric.displayValue}</td>
                      <td className={REPORT_TD_NUM}>
                        {metric.comparison
                          ? formatMetricValue(
                              metric.comparison.previous,
                              metric.definition.kind,
                            )
                          : NO_DATA_TEXT}
                      </td>
                      <td
                        className={`${REPORT_TD_CLASS} ${HEALTH_TEXT_CLASSES[metric.status]}`}
                      >
                        {HEALTH_LABELS[metric.status]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      );
    }

    case "conversion_funnel": {
      const { funnel, bottleneckLabel, bottleneckKey } = section.payload;

      return (
        <div className="space-y-2.5">
          <FunnelChart
            funnel={funnel}
            bottleneckKey={bottleneckKey}
            height={240}
            className="print-chart"
          />

          <table className={REPORT_TABLE_CLASS}>
            <thead>
              <tr>
                <th className={REPORT_TH_CLASS}>链路阶段</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>数量</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>相对首阶段</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>环节转化率</th>
              </tr>
            </thead>
            <tbody>
              {funnel.stages.map((stage) => (
                <tr
                  key={stage.key}
                  className={
                    stage.key === bottleneckKey
                      ? REPORT_HIGHLIGHT_ROW_CLASS
                      : undefined
                  }
                >
                  <td className={REPORT_TD_CLASS}>
                    {stage.label}
                    {stage.key === bottleneckKey ? (
                      <span className="ml-1.5 text-[10px] font-semibold text-status-risk">
                        主卡点
                      </span>
                    ) : null}
                  </td>
                  <td className={REPORT_TD_NUM}>{formatCount(stage.count)}</td>
                  <td className={REPORT_TD_NUM}>
                    {formatPercent(stage.rateFromFirst)}
                  </td>
                  <td className={REPORT_TD_NUM}>
                    {formatPercent(stage.rateFromPrevious)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="text-[11.5px]">
            <strong className="font-semibold text-text-muted">
              主要卡点：
            </strong>
            {bottleneckLabel}
          </p>

          {funnel.dropoffs && funnel.dropoffs.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-text-muted">
              {funnel.dropoffs.map((dropoff) => (
                <li key={`${dropoff.fromKey}->${dropoff.toKey}`}>
                  流失 {formatCount(dropoff.lostCount)} 次
                  {dropoff.reason ? `：${dropoff.reason}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    }

    case "trend_analysis": {
      const { series, annotations } = section.payload;

      if (series.length === 0) {
        return <EmptyNote text="当前未勾选任何趋势指标，本节不输出图表。" />;
      }

      return (
        <div className="space-y-2.5">
          <TrendChart series={series} height={240} className="print-chart" />
          {annotations.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-text-muted">
              {annotations.map((annotation) => (
                <li key={annotation.seriesMetricId}>{annotation.text}</li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    }

    case "error_distribution": {
      const { distribution, paretoConclusion } = section.payload;

      if (distribution.rows.length === 0) {
        return (
          <EmptyNote text="统计窗口内无失败与不准原因记录，本节仅保留结论说明。" />
        );
      }

      return (
        <div className="space-y-2.5">
          <p className="text-[11.5px] leading-relaxed text-text">
            {paretoConclusion}
          </p>
          <ParetoChart
            distribution={distribution}
            maxRows={8}
            height={230}
            className="print-chart"
          />

          <table className={REPORT_TABLE_CLASS}>
            <thead>
              <tr>
                <th className={REPORT_TH_CLASS}>阶段</th>
                <th className={REPORT_TH_CLASS}>原因分类</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>数量</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>占比</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>累计占比</th>
                <th className={REPORT_TH_CLASS}>归属方</th>
              </tr>
            </thead>
            <tbody>
              {distribution.rows.map((row, index) => {
                const isMainCause = index < distribution.paretoCutCount;

                return (
                  <tr
                    key={`${row.stage ?? "unknown"}::${row.code}`}
                    className={
                      isMainCause ? REPORT_HIGHLIGHT_ROW_CLASS : undefined
                    }
                  >
                    <td className={REPORT_TD_CLASS}>
                      {row.stage
                        ? FAILURE_STAGE_LABELS[row.stage]
                        : NO_DATA_TEXT}
                    </td>
                    <td className={REPORT_TD_CLASS}>
                      {isMainCause ? "★ " : ""}
                      {row.label}
                      <code className="ml-1 font-mono text-[10px] text-text-subtle">
                        {row.code}
                      </code>
                    </td>
                    <td className={REPORT_TD_NUM}>{formatCount(row.count)}</td>
                    <td className={REPORT_TD_NUM}>
                      {formatPercent(row.share)}
                    </td>
                    <td className={REPORT_TD_NUM}>
                      {formatPercent(row.cumulativeShare)}
                    </td>
                    <td className={REPORT_TD_CLASS}>
                      {row.ownershipParty
                        ? OWNERSHIP_LABELS[row.ownershipParty]
                        : NO_DATA_TEXT}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <p className="text-[10.5px] text-text-subtle">
            ★ 为帕累托主因，累计占比阈值{" "}
            {formatPercent(distribution.paretoThreshold, 0)}；共{" "}
            {formatCount(distribution.totalCount)} 条失败与不准事件。
          </p>
        </div>
      );
    }

    case "risk_and_collaboration": {
      const { items, diagnostics } = section.payload;

      return (
        <div className="space-y-3">
          {items.length > 0 ? (
            <table className={REPORT_TABLE_CLASS}>
              <thead>
                <tr>
                  <th className={REPORT_TH_CLASS}>风险</th>
                  <th className={REPORT_TH_CLASS}>等级</th>
                  <th className={REPORT_TH_CLASS}>说明与数据依据</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.title}>
                    <td className={`${REPORT_TD_CLASS} font-medium`}>
                      {item.title}
                    </td>
                    <td className={REPORT_TD_CLASS}>
                      {RISK_LEVEL_LABELS[item.level]}
                    </td>
                    <td className={REPORT_TD_CLASS}>
                      <p>{item.description}</p>
                      {item.evidence.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] text-text-subtle">
                          {item.evidence.map((evidence) => (
                            <li key={evidence}>{evidence}</li>
                          ))}
                        </ul>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyNote text="本期未触发风险规则，无风险条目。" />
          )}

          {diagnostics && diagnostics.length > 0 ? (
            <div>
              <BlockTitle>归属诊断</BlockTitle>
              <table className={REPORT_TABLE_CLASS}>
                <thead>
                  <tr>
                    <th className={REPORT_TH_CLASS}>诊断项</th>
                    <th className={`${REPORT_TH_CLASS} text-right`}>当前值</th>
                    <th className={REPORT_TH_CLASS}>口径</th>
                  </tr>
                </thead>
                <tbody>
                  {diagnostics.map((diagnostic) => (
                    <tr key={diagnostic.label}>
                      <td className={REPORT_TD_CLASS}>{diagnostic.label}</td>
                      <td className={REPORT_TD_NUM}>{diagnostic.status}</td>
                      <td
                        className={`${REPORT_TD_CLASS} text-[10.5px] text-text-muted`}
                      >
                        {diagnostic.detail ?? NO_DATA_TEXT}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      );
    }

    case "improvement_actions": {
      const { actions, ruleNote } = section.payload;

      if (actions.length === 0) {
        return <EmptyNote text="本期无改进行动建议。" />;
      }

      return (
        <div className="space-y-2">
          <table className={REPORT_TABLE_CLASS}>
            <thead>
              <tr>
                <th className={REPORT_TH_CLASS}>编号</th>
                <th className={REPORT_TH_CLASS}>优先级</th>
                <th className={REPORT_TH_CLASS}>行动项</th>
                <th className={REPORT_TH_CLASS}>目标</th>
                <th className={REPORT_TH_CLASS}>协同方</th>
                {external ? null : <th className={REPORT_TH_CLASS}>负责方</th>}
                <th className={REPORT_TH_CLASS}>期限</th>
              </tr>
            </thead>
            <tbody>
              {actions.map((action) => (
                <tr key={action.id}>
                  <td className={`${REPORT_TD_CLASS} font-mono text-[10.5px]`}>
                    {action.id}
                  </td>
                  <td className={`${REPORT_TD_CLASS} font-semibold`}>
                    {action.priority}
                  </td>
                  <td className={REPORT_TD_CLASS}>
                    {/* 运营人员可在线补充；打印时 textarea 的边框与背景由 CSS 去掉 */}
                    <textarea
                      className="report-editable w-full resize-y rounded-control border border-border bg-surface px-1.5 py-1 text-[11.5px] leading-relaxed text-text focus:border-action-500 focus:outline-none"
                      rows={2}
                      value={actionEdits?.[action.id] ?? action.action}
                      readOnly={onActionEdit === undefined}
                      onChange={(event) =>
                        onActionEdit?.(action.id, event.target.value)
                      }
                      aria-label={`行动项 ${action.id}`}
                    />
                  </td>
                  <td className={REPORT_TD_CLASS}>
                    {action.target ?? NO_DATA_TEXT}
                  </td>
                  <td className={REPORT_TD_CLASS}>
                    {action.party
                      ? ACTION_PARTY_LABELS[action.party]
                      : NO_DATA_TEXT}
                  </td>
                  {external ? null : (
                    <td className={REPORT_TD_CLASS}>
                      {action.owner ?? NO_DATA_TEXT}
                    </td>
                  )}
                  <td className={`${REPORT_TD_CLASS} font-mono text-[10.5px]`}>
                    {action.dueBy ?? NO_DATA_TEXT}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="text-[10.5px] leading-relaxed text-text-subtle">
            {ruleNote}
          </p>
        </div>
      );
    }

    case "metric_definitions_appendix": {
      const { definitions } = section.payload;

      if (definitions.length === 0) {
        return <EmptyNote text="当前勾选范围内无需附录的指标口径。" />;
      }

      return (
        <div className="space-y-2">
          {definitions.map((definition) => (
            <DefinitionBlock key={definition.code} definition={definition} />
          ))}
        </div>
      );
    }

    case "data_provenance_appendix": {
      const { sources, conflicts, gaps } = section.payload;

      return (
        <div className="space-y-3">
          <table className={REPORT_TABLE_CLASS}>
            <thead>
              <tr>
                <th className={REPORT_TH_CLASS}>数据源</th>
                <th className={REPORT_TH_CLASS}>工具</th>
                <th className={REPORT_TH_CLASS}>状态</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>接收</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>采纳</th>
                <th className={`${REPORT_TH_CLASS} text-right`}>丢弃</th>
                <th className={REPORT_TH_CLASS}>口径版本</th>
              </tr>
            </thead>
            <tbody>
              {sources.length === 0 ? (
                <tr>
                  <td className={REPORT_TD_CLASS} colSpan={7}>
                    未记录数据源明细
                  </td>
                </tr>
              ) : (
                sources.map((source) => (
                  <tr key={source.sourceId}>
                    <td
                      className={`${REPORT_TD_CLASS} font-mono text-[10.5px]`}
                    >
                      {source.sourceId}
                    </td>
                    <td
                      className={`${REPORT_TD_CLASS} font-mono text-[10.5px]`}
                    >
                      {source.server}/{source.tool}
                    </td>
                    <td className={REPORT_TD_CLASS}>{source.status}</td>
                    <td className={REPORT_TD_NUM}>
                      {formatCount(source.received)}
                    </td>
                    <td className={REPORT_TD_NUM}>
                      {formatCount(source.accepted)}
                    </td>
                    <td className={REPORT_TD_NUM}>
                      {formatCount(source.rejected)}
                    </td>
                    <td
                      className={`${REPORT_TD_CLASS} font-mono text-[10.5px]`}
                    >
                      {source.schemaVersion}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {conflicts.length > 0 ? (
            <div>
              <BlockTitle>跨源冲突与采信</BlockTitle>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-text-muted">
                {conflicts.map((conflict, index) => (
                  <li key={`${conflict.field}-${index}`}>
                    <code className="font-mono text-[10.5px]">
                      {conflict.field}
                    </code>
                    ：{conflict.resolution}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {gaps.length > 0 ? (
            <div>
              <BlockTitle>数据缺口</BlockTitle>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-text-muted">
                {gaps.map((gap) => (
                  <li key={gap.metricId}>
                    <code className="font-mono text-[10.5px]">
                      {gap.metricId}
                    </code>
                    ：{gap.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-[11px] text-text-subtle">本期无数据缺口。</p>
          )}
        </div>
      );
    }

    default:
      return null;
  }
}
