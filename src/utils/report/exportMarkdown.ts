import type {
  ErrorDistributionModel,
  FunnelModel,
  HealthReportModel,
  HealthScoreModel,
  ImprovementAction,
  KpiCardModel,
  MetricDefinition,
  MetricValue,
  ReportExportOptions,
  ReportExportResult,
  ReportSectionUnion,
  TrendSeriesModel,
} from "@/types";
import { DEMO_DATA_TAG, DEMO_WATERMARK_TEXT, GROUP_META } from "@/adapters";
import {
  GRANULARITY_LABELS,
  PRESET_LABELS,
  windowDays,
  windowLabel,
} from "@/utils/time";
import {
  ACTION_PARTY_LABELS,
  FAILURE_STAGE_LABELS,
  HEALTH_LABELS,
  NO_DATA_TEXT,
  OWNERSHIP_LABELS,
  VERDICT_LABELS,
  buildReportFileName,
  formatCount,
  formatDelta,
  formatDeltaRate,
  formatMetricValue,
  formatPercent,
} from "@/utils/format";

/**
 * Markdown 导出。
 *
 * 规范（SPEC.md）：
 * 1. 只渲染 report.sections 里已有的数字，导出层不做任何计算；
 * 2. 含演示数据时，标题、封面、每个受影响章节都必须带 [演示数据] 标记；
 * 3. 口径附录默认导出——这是"外部复盘"可被质疑时可自证的关键；
 * 4. externalAudience 时隐藏内部负责人、数据溯源附录等内部信息。
 */

const LINE_BREAK = "\n";

/** 把报告模型渲染为 Markdown 文本 */
export function renderReportMarkdown(
  report: HealthReportModel,
  options: ReportExportOptions,
): string {
  const external = options.externalAudience ?? false;
  const includeDefinitions = options.includeDefinitionsAppendix ?? true;
  const includeProvenance = options.includeProvenanceAppendix ?? false;

  const parts: string[] = [];

  parts.push(renderTitle(report, external));

  for (const section of report.sections) {
    if (!section.included) continue;

    if (section.id === "metric_definitions_appendix" && !includeDefinitions) {
      continue;
    }
    if (section.id === "data_provenance_appendix") {
      if (external || !includeProvenance) continue;
    }
    if (section.id === "cover") {
      // 封面信息已并入标题区，跳过避免重复
      continue;
    }

    parts.push(renderSection(section, external));
  }

  parts.push(renderFooter(report));

  return parts.filter((p) => p.trim() !== "").join(LINE_BREAK.repeat(2));
}

function demoSuffix(report: HealthReportModel): string {
  return report.meta.containsDemoData ? ` ${DEMO_DATA_TAG}` : "";
}

function renderTitle(report: HealthReportModel, external: boolean): string {
  const { meta } = report;
  const lines: string[] = [];

  lines.push(`# ${meta.title}${demoSuffix(report)}`);
  lines.push("");

  if (meta.containsDemoData) {
    lines.push(`> **${DEMO_WATERMARK_TEXT}**`);
    lines.push("");
  }

  lines.push(`| 项目 | 内容 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 供应商 | ${coverSupplier(report)} |`);
  lines.push(`| 统计窗口 | ${windowLabel(meta.window)} |`);
  lines.push(
    `| 窗口预设 | ${PRESET_LABELS[meta.window.preset]} / ${GRANULARITY_LABELS[meta.window.granularity]} |`,
  );
  lines.push(`| 综合得分 | ${report.totalScore} / 100 |`);
  lines.push(`| 体检结论 | ${VERDICT_LABELS[report.verdict]} |`);
  lines.push(`| 报告编号 | ${meta.id} |`);
  lines.push(`| 生成时间 | ${meta.generatedAt} |`);
  lines.push(`| 模板版本 | ${meta.templateVersion} |`);
  lines.push(`| 口径版本 | ${meta.origin.schemaVersion ?? NO_DATA_TEXT} |`);

  if (!external) {
    lines.push(`| 生成工具 | ${meta.generator} |`);
    if (meta.generatedBy) {
      lines.push(`| 生成人 | ${meta.generatedBy} |`);
    }
    if (meta.distribution) {
      lines.push(`| 分发范围 | ${meta.distribution} |`);
    }
  }

  if (meta.disclaimer && !meta.containsDemoData) {
    lines.push("");
    lines.push(`> ${meta.disclaimer}`);
  }

  return lines.join(LINE_BREAK);
}

function coverSupplier(report: HealthReportModel): string {
  const cover = report.sections.find((s) => s.id === "cover") as
    Extract<ReportSectionUnion, { id: "cover" }> | undefined;

  if (cover) {
    return `${cover.payload.supplierName}（${cover.payload.supplierCode}）`;
  }
  return report.meta.query.supplierCode;
}

/** 章节分发渲染 */
function renderSection(section: ReportSectionUnion, external: boolean): string {
  const heading = `## ${section.title}${
    section.origin.provenance !== "real" ? ` ${DEMO_DATA_TAG}` : ""
  }`;

  const body = renderSectionBody(section, external);
  const notes =
    section.notes && section.notes.length > 0
      ? ["", ...section.notes.map((note) => `> ${note}`)]
      : [];

  return [heading, "", ...body, ...notes].join(LINE_BREAK);
}

function renderSectionBody(
  section: ReportSectionUnion,
  external: boolean,
): string[] {
  switch (section.id) {
    case "executive_summary": {
      const { payload } = section;
      const lines: string[] = [];

      lines.push(`**体检结论：${payload.verdictLabel}**`);
      lines.push("");
      lines.push("### 主要表现");
      for (const point of payload.highlights) {
        lines.push(`- ${point.text}`);
        for (const evidence of point.evidence) {
          lines.push(`  - 依据：${evidence}`);
        }
      }

      if (payload.risks.length > 0) {
        lines.push("");
        lines.push("### 主要风险");
        for (const risk of payload.risks) {
          lines.push(`- ${risk.text}`);
          for (const evidence of risk.evidence) {
            lines.push(`  - 依据：${evidence}`);
          }
        }
      }

      lines.push("");
      lines.push("### 数据局限");
      for (const limitation of payload.limitations) {
        lines.push(`- ${limitation}`);
      }

      return lines;
    }

    case "health_score": {
      const { healthScore, radar } = section.payload;
      return renderHealthScore(healthScore, radar, external);
    }

    case "kpi_overview": {
      const { cards, metricTable } = section.payload;
      return [...renderKpiCards(cards), "", ...renderMetricTable(metricTable)];
    }

    case "conversion_funnel":
      return renderFunnel(
        section.payload.funnel,
        section.payload.bottleneckLabel,
      );

    case "trend_analysis":
      return renderTrends(section.payload.series, section.payload.annotations);

    case "error_distribution":
      return renderErrorDistribution(
        section.payload.distribution,
        section.payload.paretoConclusion,
      );

    case "risk_and_collaboration":
      return renderRisks(section.payload.items, section.payload.diagnostics);

    case "improvement_actions":
      return renderActions(
        section.payload.actions.map((action) => ({
          ...action,
          owner: external ? undefined : action.owner,
        })),
        section.payload.ruleNote,
      );

    case "metric_definitions_appendix":
      return renderDefinitions(section.payload.definitions);

    case "data_provenance_appendix":
      return renderProvenance(section.payload);

    default:
      return [];
  }
}

function renderHealthScore(
  healthScore: HealthScoreModel,
  radar: { label: string; score: number; max: number }[],
  external: boolean,
): string[] {
  const lines: string[] = [];

  lines.push(
    `综合健康度 **${healthScore.totalScore} 分**（等级：${HEALTH_LABELS[healthScore.level]}）。`,
  );
  lines.push(`口径：${healthScore.definition.formula}`);

  // 覆盖率与得分同口径导出：与预览区 CoverageNote、PDF 打印视图保持一致
  if (healthScore.coverage.scoredDomains < healthScore.coverage.totalDomains) {
    lines.push(
      `维度覆盖率 ${formatPercent(healthScore.coverage.coveredWeight, 0)}${
        healthScore.coverage.confidence === "low" ? "（低置信）" : ""
      }：${healthScore.coverage.note}`,
    );
  }

  lines.push("");
  lines.push("| 维度 | 得分 | 权重 | 加权贡献 | 等级 |");
  lines.push("| --- | ---: | ---: | ---: | --- |");

  for (const dimension of healthScore.dimensions) {
    lines.push(
      `| ${dimension.label} | ${dimension.status === "no_data" ? NO_DATA_TEXT : dimension.score} | ${formatPercent(dimension.weight, 0)} | ${dimension.status === "no_data" ? NO_DATA_TEXT : dimension.weightedContribution} | ${HEALTH_LABELS[dimension.status]} |`,
    );
  }

  if (radar.length > 0) {
    lines.push("");
    lines.push(
      `雷达图数据（满分 ${radar[0].max}）：${radar.map((r) => `${r.label} ${r.score}`).join("，")}`,
    );
  }

  if (healthScore.topIssues.length > 0) {
    lines.push("");
    lines.push("**主要扣分项**");
    for (const issue of healthScore.topIssues) {
      lines.push(`- ${issue.label}：影响 ${issue.impact} 分`);
    }
  }

  if (!external && healthScore.definition.caveats) {
    lines.push("");
    for (const caveat of healthScore.definition.caveats) {
      lines.push(`> ${caveat}`);
    }
  }

  return lines;
}

function renderKpiCards(cards: KpiCardModel[]): string[] {
  const lines: string[] = [];

  lines.push("| 分组 | 指标 | 当前值 | 环比 | 样本量 | 状态 |");
  lines.push("| --- | --- | ---: | ---: | ---: | --- |");

  for (const card of [...cards].sort((a, b) => a.order - b.order)) {
    const { metric } = card;
    lines.push(
      `| ${GROUP_META[card.group].label} ${GROUP_META[card.group].displayWeightLabel} | ${card.title} | ${metric.displayValue} | ${metric.comparison ? `${formatDelta(metric)}（${formatDeltaRate(metric.comparison.deltaRate)}）` : NO_DATA_TEXT} | ${metric.sampleSize ?? NO_DATA_TEXT} | ${HEALTH_LABELS[metric.status]} |`,
    );
  }

  return lines;
}

function renderMetricTable(metrics: MetricValue[]): string[] {
  const lines: string[] = [];

  lines.push("### 全部指标明细");
  lines.push("");
  lines.push("| 域 | 指标 | 当前值 | 状态 | 样本量 | 环比 | 口径版本 |");
  lines.push("| --- | --- | ---: | --- | ---: | ---: | --- |");

  for (const metric of metrics) {
    lines.push(
      `| ${metric.definition.domain} | ${metric.definition.name} | ${metric.displayValue} | ${HEALTH_LABELS[metric.status]} | ${metric.sampleSize ?? NO_DATA_TEXT} | ${metric.comparison ? formatDelta(metric) : NO_DATA_TEXT} | ${metric.definition.version} |`,
    );
  }

  return lines;
}

function renderFunnel(funnel: FunnelModel, bottleneckLabel: string): string[] {
  const lines: string[] = [];

  lines.push("| 阶段 | 数量 | 相对首阶段 | 环节转化率 |");
  lines.push("| --- | ---: | ---: | ---: |");

  for (const stage of funnel.stages) {
    lines.push(
      // count 为 null 表示已接通源未覆盖该阶段，输出「—」而非 null / 0
      `| ${stage.label} | ${formatCount(stage.count)} | ${formatPercent(stage.rateFromFirst)} | ${formatPercent(stage.rateFromPrevious)} |`,
    );
  }

  lines.push("");
  if (funnel.uncoveredStageCount > 0) {
    lines.push("");
    lines.push(
      `> 注：${funnel.uncoveredStageCount} 个链路阶段在当前已接通的数据源中不可观测，以「—」表示，非真实 0。`,
    );
  }
  lines.push(`**主要卡点**：${bottleneckLabel}`);

  if (funnel.dropoffs && funnel.dropoffs.length > 0) {
    lines.push("");
    lines.push("**环节流失**");
    for (const dropoff of funnel.dropoffs) {
      const from = funnel.stages.find((s) => s.key === dropoff.fromKey)?.label;
      const to = funnel.stages.find((s) => s.key === dropoff.toKey)?.label;
      lines.push(`- ${from} → ${to}：流失 ${dropoff.lostCount}`);
    }
  }

  return lines;
}

function renderTrends(
  series: TrendSeriesModel[],
  annotations: { seriesMetricId: string; text: string; date?: string }[],
): string[] {
  const lines: string[] = [];

  for (const item of series) {
    lines.push(`### ${item.definition.name}`);
    lines.push("");
    lines.push(`口径：${item.definition.formula}`);
    lines.push("");

    const validPoints = item.points.filter((p) => p.value !== null);
    if (validPoints.length === 0) {
      lines.push("窗口内无有效数据点。");
      lines.push("");
      continue;
    }

    lines.push("| 周期 | 数值 | 样本量 |");
    lines.push("| --- | ---: | ---: |");
    for (const point of item.points) {
      lines.push(
        `| ${point.label} | ${point.value === null ? NO_DATA_TEXT : formatMetricValue(point.value, item.definition.kind)} | ${point.sampleSize ?? NO_DATA_TEXT} |`,
      );
    }
    lines.push("");

    const annotation = annotations.find(
      (a) => a.seriesMetricId === item.metricId,
    );
    if (annotation) {
      lines.push(`> ${annotation.text}`);
      lines.push("");
    }
  }

  return lines;
}

function renderErrorDistribution(
  distribution: ErrorDistributionModel,
  paretoConclusion: string,
): string[] {
  const lines: string[] = [];

  lines.push(paretoConclusion);
  lines.push("");

  if (distribution.rows.length === 0) {
    lines.push("窗口内无错误分类记录。");
    return lines;
  }

  lines.push(
    "| 阶段 | 原因分类 | 次数 | 占比 | 累计占比 | 影响会话 | 平均处置(小时) | 归属方 |",
  );
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |");

  distribution.rows.forEach((row, index) => {
    const isMainCause = index < distribution.paretoCutCount;
    lines.push(
      `| ${row.stage ? FAILURE_STAGE_LABELS[row.stage] : NO_DATA_TEXT} | ${row.label}${isMainCause ? " ★" : ""} | ${row.count} | ${formatPercent(row.share)} | ${formatPercent(row.cumulativeShare)} | ${row.affectedSessions ?? NO_DATA_TEXT} | ${row.avgResolutionHours ?? NO_DATA_TEXT} | ${row.ownershipParty ? OWNERSHIP_LABELS[row.ownershipParty] : NO_DATA_TEXT} |`,
    );
  });

  lines.push("");
  lines.push(
    `★ 表示帕累托主因（累计占比达 ${formatPercent(distribution.paretoThreshold, 0)} 以内的分类），共 ${distribution.paretoCutCount} 类，合计 ${distribution.totalCount} 次失败与不准事件中的主要部分。`,
  );

  return lines;
}

function renderRisks(
  items: {
    title: string;
    description: string;
    level: string;
    evidence: string[];
  }[],
  diagnostics?: { label: string; status: string; detail?: string }[],
): string[] {
  const lines: string[] = [];

  if (items.length === 0) {
    lines.push("本期未识别出需要特别关注的风险项。");
  } else {
    lines.push("| 风险 | 等级 | 说明 | 数据依据 |");
    lines.push("| --- | --- | --- | --- |");
    for (const item of items) {
      lines.push(
        `| ${item.title} | ${item.level} | ${item.description} | ${item.evidence.join("；")} |`,
      );
    }
  }

  if (diagnostics && diagnostics.length > 0) {
    lines.push("");
    lines.push("### 归属诊断（谁的问题）");
    lines.push("");
    lines.push("| 诊断项 | 结果 | 口径 |");
    lines.push("| --- | ---: | --- |");
    for (const entry of diagnostics) {
      lines.push(
        `| ${entry.label} | ${entry.status} | ${entry.detail ?? NO_DATA_TEXT} |`,
      );
    }
  }

  return lines;
}

function renderActions(
  actions: {
    id: string;
    action: string;
    priority: string;
    owner?: string;
    party?: ImprovementAction["party"];
    dueBy?: string;
    target?: string;
  }[],
  ruleNote: string,
): string[] {
  const lines: string[] = [];

  if (actions.length === 0) {
    lines.push("本期各项指标达标，无需生成改进行动。");
    lines.push("");
    lines.push(`> ${ruleNote}`);
    return lines;
  }

  lines.push(
    "| 编号 | 优先级 | 行动建议 | 目标 | 协同方 | 建议负责方 | 建议期限 |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");

  for (const action of actions) {
    lines.push(
      `| ${action.id} | ${action.priority} | ${action.action} | ${action.target ?? NO_DATA_TEXT} | ${ACTION_PARTY_LABELS[action.party ?? "both"]} | ${action.owner ?? NO_DATA_TEXT} | ${action.dueBy ?? NO_DATA_TEXT} |`,
    );
  }

  lines.push("");
  lines.push(`> ${ruleNote}`);

  return lines;
}

function renderDefinitions(definitions: MetricDefinition[]): string[] {
  const lines: string[] = [];

  lines.push(
    "以下口径为本报告全部数字的计算依据，跨口径版本的数值不可直接比较。",
  );
  lines.push("");

  for (const definition of definitions) {
    lines.push(`### ${definition.name}（${definition.code}）`);
    lines.push("");
    lines.push(`- 域：${definition.domain}`);
    lines.push(`- 单位：${definition.unit || NO_DATA_TEXT}`);
    lines.push(
      `- 方向：${definition.direction === "higher_is_better" ? "越高越好" : "越低越好"}`,
    );
    lines.push(`- 公式：${definition.formula}`);
    if (definition.numerator) lines.push(`- 分子：${definition.numerator}`);
    if (definition.denominator) lines.push(`- 分母：${definition.denominator}`);
    lines.push(`- 统计范围：${definition.scope}`);
    if (definition.exclusions && definition.exclusions.length > 0) {
      lines.push(`- 排除项：${definition.exclusions.join("；")}`);
    }
    if (definition.thresholds) {
      const t = definition.thresholds;
      lines.push(
        `- 阈值：healthy ${t.healthy} / watch ${t.watch} / risk ${t.risk}${t.minSample !== undefined ? ` / 最小样本 ${t.minSample}` : ""}`,
      );
    }
    lines.push(`- 数据源：${definition.source}`);
    lines.push(`- 口径版本：${definition.version}`);
    if (definition.owner) lines.push(`- 口径负责人：${definition.owner}`);
    if (definition.caveats && definition.caveats.length > 0) {
      lines.push(`- 已知局限：${definition.caveats.join("；")}`);
    }
    lines.push("");
  }

  return lines;
}

function renderProvenance(payload: {
  sources: {
    sourceId: string;
    server: string;
    tool: string;
    schemaVersion: string;
    status: string;
    received: number;
    accepted: number;
    rejected: number;
    fetchedAt?: string;
  }[];
  cleanups: {
    field: string;
    action: string;
    from?: string;
    to?: string;
    reason: string;
  }[];
  conflicts: {
    refNo: string;
    field: string;
    values: { sourceId: string; value: number }[];
    resolved: number;
    resolution: string;
  }[];
  gaps: { metricId: string; reason: string }[];
}): string[] {
  const lines: string[] = [];

  lines.push("### 数据源");
  lines.push("");

  if (payload.sources.length === 0) {
    lines.push("未记录数据源明细。");
  } else {
    lines.push(
      "| 数据源 | 工具 | 口径版本 | 状态 | 接收 | 采纳 | 丢弃 | 抓取时间 |",
    );
    lines.push("| --- | --- | --- | --- | ---: | ---: | ---: | --- |");
    for (const source of payload.sources) {
      lines.push(
        `| ${source.sourceId} | ${source.server}/${source.tool} | ${source.schemaVersion} | ${source.status} | ${source.received} | ${source.accepted} | ${source.rejected} | ${source.fetchedAt ?? NO_DATA_TEXT} |`,
      );
    }
  }

  if (payload.cleanups.length > 0) {
    lines.push("");
    lines.push(`### 清洗记录（前 ${payload.cleanups.length} 条）`);
    lines.push("");
    lines.push("| 字段 | 动作 | 原值 | 归一化值 | 原因 |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const cleanup of payload.cleanups) {
      lines.push(
        `| ${cleanup.field} | ${cleanup.action} | ${cleanup.from ?? NO_DATA_TEXT} | ${cleanup.to ?? NO_DATA_TEXT} | ${cleanup.reason} |`,
      );
    }
  }

  if (payload.conflicts.length > 0) {
    lines.push("");
    lines.push("### 跨源冲突与采信");
    lines.push("");
    lines.push("| 单据号 | 字段 | 各源取值 | 采信值 | 采信规则 |");
    lines.push("| --- | --- | --- | ---: | --- |");
    for (const conflict of payload.conflicts) {
      lines.push(
        `| ${conflict.refNo} | ${conflict.field} | ${conflict.values.map((v) => `${v.sourceId}=${v.value}`).join("；")} | ${conflict.resolved} | ${conflict.resolution} |`,
      );
    }
  }

  if (payload.gaps.length > 0) {
    lines.push("");
    lines.push("### 数据缺口");
    lines.push("");
    for (const gap of payload.gaps) {
      lines.push(`- ${gap.metricId}：${gap.reason}`);
    }
  }

  return lines;
}

function renderFooter(report: HealthReportModel): string {
  const lines: string[] = [];

  lines.push("---");
  lines.push("");
  lines.push(
    `报告编号 ${report.meta.id}｜窗口 ${windowLabel(report.meta.window)}（${windowDays(report.meta.window)} 天）｜生成于 ${report.meta.generatedAt}｜模板 ${report.meta.templateVersion}`,
  );

  if (report.meta.disclaimer) {
    lines.push("");
    lines.push(`> ${report.meta.disclaimer}`);
  }

  return lines.join(LINE_BREAK);
}

/** 导出 Markdown 文件（浏览器下载） */
export function exportReportMarkdown(
  report: HealthReportModel,
  options: ReportExportOptions,
): ReportExportResult {
  const content = renderReportMarkdown(report, options);
  const fileName =
    options.fileName ??
    buildReportFileName(
      report.meta.query.supplierCode,
      report.meta.window.start,
      report.meta.window.end,
      "md",
    );

  triggerDownload(content, fileName, "text/markdown;charset=utf-8");

  return {
    format: "markdown",
    fileName,
    content,
    byteLength: new TextEncoder().encode(content).length,
    containsDemoData: report.meta.containsDemoData,
    exportedAt: new Date().toISOString(),
  };
}

/** 触发浏览器下载；SSR / 测试环境下跳过 */
export function triggerDownload(
  content: string,
  fileName: string,
  mimeType: string,
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";

  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // 延迟释放，避免部分浏览器下载被中断
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
