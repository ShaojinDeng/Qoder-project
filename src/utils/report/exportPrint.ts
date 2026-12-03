import type {
  HealthReportModel,
  MetricGroup,
  ReportExportOptions,
  ReportExportResult,
  ReportSectionUnion,
} from "@/types";
import { DEMO_DATA_TAG, DEMO_WATERMARK_TEXT, GROUP_META } from "@/adapters";
import {
  GRANULARITY_LABELS,
  PRESET_LABELS,
  windowDays,
  windowLabel,
} from "@/utils/time";
import { triggerDownload } from "./exportMarkdown";
import {
  ACTION_PARTY_LABELS,
  FAILURE_STAGE_LABELS,
  HEALTH_LABELS,
  NO_DATA_TEXT,
  OWNERSHIP_LABELS,
  VERDICT_LABELS,
  buildReportFileName,
  formatDelta,
  formatDeltaRate,
  formatMetricValue,
  formatPercent,
} from "@/utils/format";

/**
 * PDF 导出：浏览器打印视图。
 *
 * 不在前端生成 PDF 二进制，而是渲染一份自带打印样式的独立 HTML，
 * 交给浏览器打印对话框另存为 PDF。理由：
 * 1. 分页、字体、页眉页脚由浏览器统一处理，跨平台稳定；
 * 2. 不引入体积可观的 PDF 库；
 * 3. 打印内容本身就是可归档的 HTML，便于二次核对。
 *
 * 与 Markdown 导出一致：本层零计算，只渲染 report.sections 里已有的数字。
 */

/** 转义 HTML，报告里的供应商名称等字段来自外部数据源，必须转义 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 表格单元格：null / undefined / 空串 一律渲染为占位符 */
function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "")
    return NO_DATA_TEXT;
  return escapeHtml(String(value));
}

/** 数值右对齐单元格 */
function num(value: string | number | null | undefined): string {
  return `<td class="num">${cell(value)}</td>`;
}

/** 打印样式：独立于应用样式，保证打印结果不受看板 CSS 影响 */
const PRINT_STYLES = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: "Inter", "Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
    font-size: 10.5pt;
    line-height: 1.55;
    color: #1f2933;
    background: #fff;
    font-variant-numeric: tabular-nums;
  }
  h1 { font-size: 18pt; margin: 0 0 4pt; letter-spacing: 0; }
  h2 {
    font-size: 13pt; margin: 0 0 6pt; padding-bottom: 3pt;
    border-bottom: 1px solid #c3cad3; letter-spacing: 0;
  }
  h3 { font-size: 11pt; margin: 10pt 0 4pt; letter-spacing: 0; }
  p { margin: 0 0 6pt; }
  section { break-inside: auto; margin-bottom: 14pt; }
  .report-meta { width: 100%; border-collapse: collapse; margin-bottom: 8pt; }
  .report-meta td { padding: 2pt 6pt 2pt 0; vertical-align: top; }
  .report-meta td:first-child { color: #5b6672; white-space: nowrap; width: 84pt; }
  table.data { width: 100%; border-collapse: collapse; margin: 4pt 0 8pt; }
  table.data th, table.data td {
    border: 1px solid #dfe3e8; padding: 3pt 5pt; text-align: left; vertical-align: top;
  }
  table.data th { background: #f6f7f9; font-weight: 600; color: #5b6672; }
  td.num, th.num { text-align: right; }
  ul { margin: 0 0 6pt; padding-left: 16pt; }
  li { margin-bottom: 2pt; }
  .watermark {
    border: 1px dashed #7a5cc4; color: #7a5cc4; background: #f7f5fd;
    padding: 6pt 8pt; margin-bottom: 10pt; font-weight: 600; font-size: 10pt;
  }
  .demo-tag { color: #7a5cc4; font-weight: 600; font-size: 9pt; white-space: nowrap; }
  .verdict {
    display: inline-block; border: 1px solid #c3cad3; border-radius: 4px;
    padding: 2pt 8pt; font-weight: 600;
  }
  .score { font-size: 22pt; font-weight: 600; line-height: 1.1; }
  .notes { color: #5b6672; font-size: 9.5pt; }
  .notes p { margin: 0 0 2pt; }
  .footer {
    margin-top: 14pt; padding-top: 6pt; border-top: 1px solid #dfe3e8;
    color: #5b6672; font-size: 9pt;
  }
  .avoid-break { break-inside: avoid; }
  .page-break { break-before: page; }
  @page { margin: 16mm 14mm; }
`;

/** 把报告渲染为可打印的独立 HTML 文档 */
export function renderReportPrintHtml(
  report: HealthReportModel,
  options: ReportExportOptions,
): string {
  const external = options.externalAudience ?? false;
  const includeDefinitions = options.includeDefinitionsAppendix ?? true;
  const includeProvenance = options.includeProvenanceAppendix ?? false;
  const pageSize = options.pageSize ?? "a4";

  const parts: string[] = [];
  parts.push(renderHeader(report, external));

  for (const section of report.sections) {
    if (!section.included) continue;
    if (section.id === "cover") continue;
    if (section.id === "metric_definitions_appendix" && !includeDefinitions)
      continue;
    if (
      section.id === "data_provenance_appendix" &&
      (external || !includeProvenance)
    ) {
      continue;
    }
    parts.push(renderPrintSection(section, external));
  }

  parts.push(renderPrintFooter(report));

  return [
    "<!DOCTYPE html>",
    `<html lang="zh-CN">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(report.meta.title)}</title>`,
    `<style>@page { size: ${pageSize === "letter" ? "letter" : "A4"}; }${PRINT_STYLES}</style>`,
    "</head>",
    "<body>",
    ...parts,
    "</body>",
    "</html>",
  ].join("\n");
}

/** 文档头：标题、水印、元信息表 */
function renderHeader(report: HealthReportModel, external: boolean): string {
  const { meta } = report;
  const lines: string[] = [];
  const supplier = coverSupplier(report);

  lines.push("<header>");
  lines.push(
    `<h1>${escapeHtml(meta.title)}${
      meta.containsDemoData
        ? ` <span class="demo-tag">${DEMO_DATA_TAG}</span>`
        : ""
    }</h1>`,
  );

  if (meta.containsDemoData) {
    lines.push(
      `<div class="watermark">${escapeHtml(DEMO_WATERMARK_TEXT)}</div>`,
    );
  }

  lines.push('<table class="report-meta">');
  lines.push(metaRow("供应商", supplier));
  lines.push(
    metaRow(
      "统计窗口",
      `${windowLabel(meta.window)}（${windowDays(meta.window)} 天）`,
    ),
  );
  lines.push(
    metaRow(
      "窗口口径",
      `${PRESET_LABELS[meta.window.preset]} / ${GRANULARITY_LABELS[meta.window.granularity]}`,
    ),
  );
  lines.push(
    metaRow(
      "综合得分",
      `<span class="score">${report.totalScore}</span> / 100`,
    ),
  );
  lines.push(
    metaRow(
      "体检结论",
      `<span class="verdict">${VERDICT_LABELS[report.verdict]}</span>`,
    ),
  );
  lines.push(metaRow("报告编号", escapeHtml(meta.id)));
  lines.push(metaRow("生成时间", escapeHtml(meta.generatedAt)));
  lines.push(metaRow("模板版本", escapeHtml(meta.templateVersion)));
  lines.push(metaRow("口径版本", cell(meta.origin.schemaVersion)));

  if (!external) {
    lines.push(metaRow("生成工具", escapeHtml(meta.generator)));
    if (meta.generatedBy)
      lines.push(metaRow("生成人", escapeHtml(meta.generatedBy)));
    if (meta.distribution)
      lines.push(metaRow("分发范围", escapeHtml(meta.distribution)));
  }

  lines.push("</table>");

  if (meta.disclaimer && !meta.containsDemoData) {
    lines.push(`<p class="notes">${escapeHtml(meta.disclaimer)}</p>`);
  }

  lines.push("</header>");
  return lines.join("\n");
}

function metaRow(label: string, valueHtml: string): string {
  return `<tr><td>${escapeHtml(label)}</td><td>${valueHtml}</td></tr>`;
}

function coverSupplier(report: HealthReportModel): string {
  const cover = report.sections.find((s) => s.id === "cover");
  if (cover && cover.id === "cover") {
    return `${escapeHtml(cover.payload.supplierName)}（${escapeHtml(cover.payload.supplierCode)}）`;
  }
  return escapeHtml(report.meta.query.supplierCode);
}

/** 章节外壳：标题 + 演示标记 + 正文 + 备注 */
function renderPrintSection(
  section: ReportSectionUnion,
  external: boolean,
): string {
  const demoTag =
    section.origin.provenance !== "real"
      ? ` <span class="demo-tag">${DEMO_DATA_TAG}</span>`
      : "";

  const isAppendix =
    section.id === "metric_definitions_appendix" ||
    section.id === "data_provenance_appendix";

  const lines: string[] = [];
  lines.push(`<section${isAppendix ? ' class="page-break"' : ""}>`);
  lines.push(`<h2>${escapeHtml(section.title)}${demoTag}</h2>`);
  lines.push(renderPrintBody(section, external));

  if (section.notes && section.notes.length > 0) {
    lines.push('<div class="notes">');
    for (const note of section.notes) lines.push(`<p>${escapeHtml(note)}</p>`);
    lines.push("</div>");
  }

  lines.push("</section>");
  return lines.join("\n");
}

/** 章节正文分发（id 为判别字段，可直接收窄 payload 类型） */
function renderPrintBody(
  section: ReportSectionUnion,
  external: boolean,
): string {
  switch (section.id) {
    case "executive_summary": {
      const { verdictLabel, highlights, risks, limitations } = section.payload;
      const lines: string[] = [];

      lines.push(
        `<p><strong>体检结论：</strong><span class="verdict">${escapeHtml(verdictLabel)}</span></p>`,
      );
      lines.push("<h3>主要表现</h3>");
      lines.push(renderSummaryPoints(highlights));

      if (risks.length > 0) {
        lines.push("<h3>主要风险</h3>");
        lines.push(renderSummaryPoints(risks));
      }

      lines.push("<h3>数据局限</h3><ul>");
      for (const limitation of limitations) {
        lines.push(`<li>${escapeHtml(limitation)}</li>`);
      }
      lines.push("</ul>");

      return lines.join("\n");
    }

    case "health_score": {
      const { healthScore, radar } = section.payload;
      const lines: string[] = [];

      lines.push(
        `<p>综合健康度 <strong>${healthScore.totalScore} 分</strong>（等级：${
          HEALTH_LABELS[healthScore.level]
        }）。口径：${escapeHtml(healthScore.definition.formula)}</p>`,
      );

      // 覆盖率提示与预览区同源，导出 PDF 时不能丢，否则会被读成全维度结论
      if (
        healthScore.coverage.scoredDomains < healthScore.coverage.totalDomains
      ) {
        lines.push(
          `<p class="notes">维度覆盖率 ${formatPercent(healthScore.coverage.coveredWeight, 0)}${
            healthScore.coverage.confidence === "low" ? "（低置信）" : ""
          }：${escapeHtml(healthScore.coverage.note)}</p>`,
        );
      }

      lines.push('<table class="data avoid-break">');
      lines.push(
        '<thead><tr><th>维度</th><th class="num">得分</th><th class="num">权重</th><th class="num">加权贡献</th><th>等级</th></tr></thead><tbody>',
      );
      for (const dimension of healthScore.dimensions) {
        const noData = dimension.status === "no_data";
        lines.push(
          `<tr><td>${escapeHtml(dimension.label)}</td>${num(noData ? null : dimension.score)}${num(
            formatPercent(dimension.weight, 0),
          )}${num(noData ? null : dimension.weightedContribution)}<td>${
            HEALTH_LABELS[dimension.status]
          }</td></tr>`,
        );
      }
      lines.push("</tbody></table>");

      if (radar.length > 0) {
        lines.push(
          `<p class="notes">雷达图数据（满分 ${radar[0].max}）：${escapeHtml(
            radar.map((r) => `${r.label} ${r.score}`).join("，"),
          )}</p>`,
        );
      }

      if (healthScore.topIssues.length > 0) {
        lines.push("<h3>主要扣分项</h3><ul>");
        for (const issue of healthScore.topIssues) {
          lines.push(
            `<li>${escapeHtml(issue.label)}：影响 ${issue.impact} 分</li>`,
          );
        }
        lines.push("</ul>");
      }

      if (!external && healthScore.definition.caveats) {
        for (const caveat of healthScore.definition.caveats) {
          lines.push(`<p class="notes">${escapeHtml(caveat)}</p>`);
        }
      }

      return lines.join("\n");
    }

    case "kpi_overview": {
      const { cards, metricTable } = section.payload;
      const lines: string[] = [];

      // 按展示分组拆两张表，与看板/报告预览/Markdown 导出同口径
      const GROUP_ORDER: MetricGroup[] = ["technical", "business"];
      for (const group of GROUP_ORDER) {
        const groupCards = [...cards]
          .filter((card) => card.group === group)
          .sort((a, b) => a.order - b.order);
        if (groupCards.length === 0) continue;
        const meta = GROUP_META[group];

        lines.push(
          `<h3>${escapeHtml(meta.label)} · 展示权重 ${escapeHtml(meta.displayWeightLabel)}</h3>`,
        );
        lines.push('<table class="data avoid-break">');
        lines.push(
          '<thead><tr><th>指标</th><th class="num">当前值</th><th class="num">环比</th><th class="num">样本量</th><th>状态</th></tr></thead><tbody>',
        );
        for (const card of groupCards) {
          const { metric } = card;
          lines.push(
            `<tr><td>${escapeHtml(card.title)}</td>${num(metric.displayValue)}${num(
              metric.comparison
                ? `${formatDelta(metric)}（${formatDeltaRate(metric.comparison.deltaRate)}）`
                : null,
            )}${num(metric.sampleSize)}<td>${HEALTH_LABELS[metric.status]}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      lines.push("<h3>全部指标明细</h3>");
      lines.push('<table class="data">');
      lines.push(
        '<thead><tr><th>域</th><th>指标</th><th class="num">当前值</th><th>状态</th><th class="num">样本量</th><th class="num">环比</th><th>口径版本</th></tr></thead><tbody>',
      );
      for (const metric of metricTable) {
        lines.push(
          `<tr><td>${escapeHtml(metric.definition.domain)}</td><td>${escapeHtml(
            metric.definition.name,
          )}</td>${num(metric.displayValue)}<td>${HEALTH_LABELS[metric.status]}</td>${num(
            metric.sampleSize,
          )}${num(metric.comparison ? formatDelta(metric) : null)}<td>${escapeHtml(
            metric.definition.version,
          )}</td></tr>`,
        );
      }
      lines.push("</tbody></table>");

      return lines.join("\n");
    }

    case "conversion_funnel": {
      const { funnel, bottleneckLabel } = section.payload;
      const lines: string[] = [];

      lines.push('<table class="data avoid-break">');
      lines.push(
        '<thead><tr><th>阶段</th><th class="num">数量</th><th class="num">相对首阶段</th><th class="num">环节转化率</th></tr></thead><tbody>',
      );
      for (const stage of funnel.stages) {
        lines.push(
          `<tr><td>${escapeHtml(stage.label)}</td>${num(stage.count)}${num(
            formatPercent(stage.rateFromFirst),
          )}${num(formatPercent(stage.rateFromPrevious))}</tr>`,
        );
      }
      lines.push("</tbody></table>");
      lines.push(
        `<p><strong>主要卡点：</strong>${escapeHtml(bottleneckLabel)}</p>`,
      );

      if (funnel.dropoffs && funnel.dropoffs.length > 0) {
        lines.push("<h3>环节流失</h3><ul>");
        for (const dropoff of funnel.dropoffs) {
          const from = funnel.stages.find(
            (s) => s.key === dropoff.fromKey,
          )?.label;
          const to = funnel.stages.find((s) => s.key === dropoff.toKey)?.label;
          lines.push(
            `<li>${escapeHtml(from ?? dropoff.fromKey)} → ${escapeHtml(
              to ?? dropoff.toKey,
            )}：流失 ${dropoff.lostCount}${
              dropoff.reason ? `（${escapeHtml(dropoff.reason)}）` : ""
            }</li>`,
          );
        }
        lines.push("</ul>");
      }

      return lines.join("\n");
    }

    case "trend_analysis": {
      const { series, annotations } = section.payload;
      const lines: string[] = [];

      for (const item of series) {
        lines.push(`<div class="avoid-break">`);
        lines.push(`<h3>${escapeHtml(item.definition.name)}</h3>`);
        lines.push(
          `<p class="notes">口径：${escapeHtml(item.definition.formula)}</p>`,
        );

        const validPoints = item.points.filter((p) => p.value !== null);
        if (validPoints.length === 0) {
          lines.push("<p>窗口内无有效数据点。</p></div>");
          continue;
        }

        lines.push('<table class="data">');
        lines.push(
          '<thead><tr><th>周期</th><th class="num">数值</th><th class="num">样本量</th></tr></thead><tbody>',
        );
        for (const point of item.points) {
          lines.push(
            `<tr><td>${escapeHtml(point.label)}</td>${num(
              point.value === null
                ? null
                : formatMetricValue(point.value, item.definition.kind),
            )}${num(point.sampleSize)}</tr>`,
          );
        }
        lines.push("</tbody></table>");

        const annotation = annotations.find(
          (a) => a.seriesMetricId === item.metricId,
        );
        if (annotation) {
          lines.push(`<p class="notes">${escapeHtml(annotation.text)}</p>`);
        }
        lines.push("</div>");
      }

      return lines.join("\n");
    }

    case "error_distribution": {
      const { distribution, paretoConclusion } = section.payload;
      const lines: string[] = [];

      lines.push(`<p>${escapeHtml(paretoConclusion)}</p>`);

      if (distribution.rows.length === 0) {
        lines.push("<p>窗口内无错误分类记录。</p>");
        return lines.join("\n");
      }

      lines.push('<table class="data">');
      lines.push(
        '<thead><tr><th>阶段</th><th>原因分类</th><th class="num">次数</th><th class="num">占比</th><th class="num">累计占比</th><th class="num">影响会话</th><th class="num">平均处置(小时)</th><th>归属方</th></tr></thead><tbody>',
      );
      distribution.rows.forEach((row, index) => {
        const isMainCause = index < distribution.paretoCutCount;
        lines.push(
          `<tr><td>${cell(
            row.stage ? FAILURE_STAGE_LABELS[row.stage] : null,
          )}</td><td>${escapeHtml(row.label)}${isMainCause ? " ★" : ""}</td>${num(
            row.count,
          )}${num(formatPercent(row.share))}${num(
            formatPercent(row.cumulativeShare),
          )}${num(row.affectedSessions)}${num(row.avgResolutionHours)}<td>${cell(
            row.ownershipParty ? OWNERSHIP_LABELS[row.ownershipParty] : null,
          )}</td></tr>`,
        );
      });
      lines.push("</tbody></table>");
      lines.push(
        `<p class="notes">★ 表示帕累托主因（累计占比达 ${formatPercent(
          distribution.paretoThreshold,
          0,
        )} 以内的分类），共 ${distribution.paretoCutCount} 类。</p>`,
      );

      return lines.join("\n");
    }

    case "risk_and_collaboration": {
      const { items, diagnostics } = section.payload;
      const lines: string[] = [];

      if (items.length === 0) {
        lines.push("<p>本期未识别出需要特别关注的风险项。</p>");
      } else {
        lines.push('<table class="data">');
        lines.push(
          "<thead><tr><th>风险</th><th>等级</th><th>说明</th><th>数据依据</th></tr></thead><tbody>",
        );
        for (const item of items) {
          lines.push(
            `<tr><td>${escapeHtml(item.title)}</td><td>${escapeHtml(
              item.level,
            )}</td><td>${escapeHtml(item.description)}</td><td>${escapeHtml(
              item.evidence.join("；"),
            )}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      if (diagnostics && diagnostics.length > 0) {
        lines.push(
          '<h3>归属诊断（谁的问题）</h3><table class="data avoid-break">',
        );
        lines.push(
          '<thead><tr><th>诊断项</th><th class="num">结果</th><th>口径</th></tr></thead><tbody>',
        );
        for (const entry of diagnostics) {
          lines.push(
            `<tr><td>${escapeHtml(entry.label)}</td>${num(entry.status)}<td>${cell(
              entry.detail,
            )}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      return lines.join("\n");
    }

    case "improvement_actions": {
      const { actions, ruleNote } = section.payload;
      const lines: string[] = [];

      if (actions.length === 0) {
        lines.push("<p>本期各项指标达标，无需生成改进行动。</p>");
      } else {
        lines.push('<table class="data">');
        lines.push(
          `<thead><tr><th>编号</th><th>优先级</th><th>行动建议</th><th>目标</th><th>协同方</th>${
            external ? "" : "<th>建议负责方</th>"
          }<th>建议期限</th></tr></thead><tbody>`,
        );
        for (const action of actions) {
          lines.push(
            `<tr><td>${escapeHtml(action.id)}</td><td>${escapeHtml(
              action.priority,
            )}</td><td>${escapeHtml(action.action)}</td><td>${cell(
              action.target,
            )}</td><td>${cell(
              ACTION_PARTY_LABELS[action.party ?? "both"],
            )}</td>${external ? "" : `<td>${cell(action.owner)}</td>`}<td>${cell(
              action.dueBy,
            )}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      lines.push(`<p class="notes">${escapeHtml(ruleNote)}</p>`);
      return lines.join("\n");
    }

    case "metric_definitions_appendix": {
      const lines: string[] = [];
      lines.push(
        "<p>以下口径为本报告全部数字的计算依据，跨口径版本的数值不可直接比较。</p>",
      );

      for (const definition of section.payload.definitions) {
        const t = definition.thresholds;
        lines.push('<div class="avoid-break">');
        lines.push(
          `<h3>${escapeHtml(definition.name)}（${escapeHtml(definition.code)}）</h3>`,
        );
        lines.push('<table class="data">');
        lines.push(metaRow("域", escapeHtml(definition.domain)));
        lines.push(metaRow("单位", cell(definition.unit)));
        lines.push(
          metaRow(
            "方向",
            definition.direction === "higher_is_better"
              ? "越高越好"
              : "越低越好",
          ),
        );
        lines.push(metaRow("公式", escapeHtml(definition.formula)));
        if (definition.numerator)
          lines.push(metaRow("分子", escapeHtml(definition.numerator)));
        if (definition.denominator) {
          lines.push(metaRow("分母", escapeHtml(definition.denominator)));
        }
        lines.push(metaRow("统计范围", escapeHtml(definition.scope)));
        if (definition.exclusions && definition.exclusions.length > 0) {
          lines.push(
            metaRow("排除项", escapeHtml(definition.exclusions.join("；"))),
          );
        }
        if (t) {
          lines.push(
            metaRow(
              "阈值",
              `healthy ${t.healthy} / watch ${t.watch} / risk ${t.risk}${
                t.minSample !== undefined ? ` / 最小样本 ${t.minSample}` : ""
              }`,
            ),
          );
        }
        lines.push(metaRow("数据源", escapeHtml(definition.source)));
        lines.push(metaRow("口径版本", escapeHtml(definition.version)));
        if (!external && definition.owner) {
          lines.push(metaRow("口径负责人", escapeHtml(definition.owner)));
        }
        if (definition.caveats && definition.caveats.length > 0) {
          lines.push(
            metaRow("已知局限", escapeHtml(definition.caveats.join("；"))),
          );
        }
        lines.push("</table></div>");
      }

      return lines.join("\n");
    }

    case "data_provenance_appendix": {
      const { sources, cleanups, conflicts, gaps } = section.payload;
      const lines: string[] = [];

      lines.push("<h3>数据源</h3>");
      if (sources.length === 0) {
        lines.push("<p>未记录数据源明细。</p>");
      } else {
        lines.push('<table class="data">');
        lines.push(
          '<thead><tr><th>数据源</th><th>工具</th><th>口径版本</th><th>状态</th><th class="num">接收</th><th class="num">采纳</th><th class="num">丢弃</th><th>抓取时间</th></tr></thead><tbody>',
        );
        for (const source of sources) {
          lines.push(
            `<tr><td>${escapeHtml(source.sourceId)}</td><td>${escapeHtml(
              `${source.server}/${source.tool}`,
            )}</td><td>${escapeHtml(source.schemaVersion)}</td><td>${escapeHtml(
              source.status,
            )}</td>${num(source.received)}${num(source.accepted)}${num(
              source.rejected,
            )}<td>${cell(source.fetchedAt)}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      if (cleanups.length > 0) {
        lines.push(`<h3>清洗记录（前 ${cleanups.length} 条）</h3>`);
        lines.push('<table class="data">');
        lines.push(
          "<thead><tr><th>字段</th><th>动作</th><th>原值</th><th>归一化值</th><th>原因</th></tr></thead><tbody>",
        );
        for (const cleanup of cleanups) {
          lines.push(
            `<tr><td>${escapeHtml(cleanup.field)}</td><td>${escapeHtml(
              cleanup.action,
            )}</td><td>${cell(cleanup.from)}</td><td>${cell(
              cleanup.to,
            )}</td><td>${escapeHtml(cleanup.reason)}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      if (conflicts.length > 0) {
        lines.push("<h3>跨源冲突与采信</h3>");
        lines.push('<table class="data">');
        lines.push(
          '<thead><tr><th>单据号</th><th>字段</th><th>各源取值</th><th class="num">采信值</th><th>采信规则</th></tr></thead><tbody>',
        );
        for (const conflict of conflicts) {
          lines.push(
            `<tr><td>${escapeHtml(conflict.refNo)}</td><td>${escapeHtml(
              conflict.field,
            )}</td><td>${escapeHtml(
              conflict.values.map((v) => `${v.sourceId}=${v.value}`).join("；"),
            )}</td>${num(conflict.resolved)}<td>${escapeHtml(
              conflict.resolution,
            )}</td></tr>`,
          );
        }
        lines.push("</tbody></table>");
      }

      if (gaps.length > 0) {
        lines.push("<h3>数据缺口</h3><ul>");
        for (const gap of gaps) {
          lines.push(
            `<li>${escapeHtml(gap.metricId)}：${escapeHtml(gap.reason)}</li>`,
          );
        }
        lines.push("</ul>");
      }

      return lines.join("\n");
    }

    default:
      return "";
  }
}

function renderSummaryPoints(
  points: { text: string; evidence: string[] }[],
): string {
  const lines: string[] = ["<ul>"];
  for (const point of points) {
    lines.push("<li>");
    lines.push(escapeHtml(point.text));
    if (point.evidence.length > 0) {
      lines.push("<ul>");
      for (const evidence of point.evidence) {
        lines.push(`<li>依据：${escapeHtml(evidence)}</li>`);
      }
      lines.push("</ul>");
    }
    lines.push("</li>");
  }
  lines.push("</ul>");
  return lines.join("\n");
}

function renderPrintFooter(report: HealthReportModel): string {
  const { meta } = report;
  const lines: string[] = [];

  lines.push('<div class="footer">');
  lines.push(
    `<p>报告编号 ${escapeHtml(meta.id)}｜窗口 ${escapeHtml(
      windowLabel(meta.window),
    )}（${windowDays(meta.window)} 天）｜生成于 ${escapeHtml(
      meta.generatedAt,
    )}｜模板 ${escapeHtml(meta.templateVersion)}｜口径版本 ${cell(
      meta.origin.schemaVersion,
    )}</p>`,
  );
  if (meta.disclaimer) {
    lines.push(`<p>${escapeHtml(meta.disclaimer)}</p>`);
  }
  lines.push("</div>");

  return lines.join("\n");
}

/**
 * 打开打印视图并调起浏览器打印对话框。
 * 使用隐藏 iframe，避免打断用户当前看板状态。
 */
export function exportReportPrint(
  report: HealthReportModel,
  options: ReportExportOptions,
): ReportExportResult {
  const html = renderReportPrintHtml(report, options);
  const fileName =
    options.fileName ??
    buildReportFileName(
      report.meta.query.supplierCode,
      report.meta.window.start,
      report.meta.window.end,
      "html",
    );

  openPrintView(html, report.meta.title);

  return {
    format: options.format === "pdf" ? "pdf" : "print_html",
    fileName,
    content: html,
    byteLength: new TextEncoder().encode(html).length,
    containsDemoData: report.meta.containsDemoData,
    exportedAt: new Date().toISOString(),
  };
}

/** 下载打印视图 HTML（便于归档或换机器打印） */
export function downloadReportPrintHtml(
  report: HealthReportModel,
  options: ReportExportOptions,
): ReportExportResult {
  const html = renderReportPrintHtml(report, options);
  const fileName =
    options.fileName ??
    buildReportFileName(
      report.meta.query.supplierCode,
      report.meta.window.start,
      report.meta.window.end,
      "html",
    );

  triggerDownload(html, fileName, "text/html;charset=utf-8");

  return {
    format: "print_html",
    fileName,
    content: html,
    byteLength: new TextEncoder().encode(html).length,
    containsDemoData: report.meta.containsDemoData,
    exportedAt: new Date().toISOString(),
  };
}

/**
 * 在隐藏 iframe 中渲染打印视图并调起打印。
 * 非浏览器环境（测试 / SSR）下静默跳过。
 */
export function openPrintView(html: string, title: string): void {
  if (typeof document === "undefined") return;

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("title", title);
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";

  document.body.appendChild(frame);

  const doc = frame.contentDocument;
  if (!doc) {
    document.body.removeChild(frame);
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    if (frame.parentNode) frame.parentNode.removeChild(frame);
  };

  // 等样式与内容就绪后再打印，避免空白页
  const runPrint = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } finally {
      // 打印对话框关闭后再移除，部分浏览器打印时会同步读取 DOM
      setTimeout(cleanup, 1000);
    }
  };

  if (frame.contentWindow?.document.readyState === "complete") {
    setTimeout(runPrint, 100);
  } else {
    frame.onload = () => setTimeout(runPrint, 100);
    setTimeout(runPrint, 300);
  }
}
