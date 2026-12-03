import type {
  AdaptedDataset,
  MetricDefinition,
  MetricGroup,
  MetricId,
  MetricValue,
  ReportMeta,
  ReportSection,
  ReportSectionUnion,
  ReportVerdict,
  SupplierMetricSnapshot,
} from "@/types";
import { getMetricDefinition, METRIC_GROUPS } from "@/adapters";
import { formatCount } from "@/utils/format";
import { windowLabel } from "@/utils/time";
import { findFunnelBottleneck } from "@/utils/aggregate";
import { toRadarData } from "@/utils/scoring";
import { KPI_METRIC_ORDER, listNoDataMetrics } from "@/utils/snapshot";
import {
  buildHighlights,
  buildLimitations,
  buildOverallStatement,
  buildParetoConclusion,
  buildRisks,
  verdictLabel,
} from "./verdict";
import { buildImprovementActions, buildRiskItems } from "./actions";

/**
 * 报告章节组装。
 *
 * 每个章节都必须声明 `referencedDefinitions`，
 * 导出时据此生成口径附录，保证"报告里出现的每个数字都能查到口径"。
 */

export interface BuildSectionsInput {
  snapshot: SupplierMetricSnapshot;
  dataset?: AdaptedDataset;
  meta: ReportMeta;
  verdict: ReportVerdict;
}

/** 构建全部章节（按 order 排序） */
export function buildReportSections(
  input: BuildSectionsInput,
): ReportSectionUnion[] {
  const sections: ReportSectionUnion[] = [
    buildCover(input),
    buildExecutiveSummary(input),
    buildHealthScoreSection(input),
    buildKpiSection(input),
    buildFunnelSection(input),
    buildTrendSection(input),
    buildErrorDistributionSection(input),
    buildRiskSection(input),
    buildImprovementSection(input),
    buildDefinitionsAppendix(input),
    buildProvenanceAppendix(input),
  ];

  return sections.sort((a, b) => a.order - b.order);
}

/** 章节公共字段构造器，减少重复 */
function section<TId extends ReportSectionUnion["id"]>(
  id: TId,
  title: string,
  order: number,
  payload: ReportSection<TId>["payload"],
  referencedDefinitions: MetricDefinition[],
  origin: ReportMeta["origin"],
  notes?: string[],
): ReportSection<TId> {
  return {
    id,
    title,
    order,
    included: true,
    payload,
    referencedDefinitions,
    origin,
    ...(notes && notes.length > 0 ? { notes } : {}),
  };
}

function buildCover(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta, verdict } = input;

  return section(
    "cover",
    "封面",
    10,
    {
      supplierCode: snapshot.supplier.code,
      supplierName: snapshot.supplier.name,
      windowLabel: windowLabel(meta.window),
      verdict,
      verdictLabel: verdictLabel(verdict),
      totalScore: snapshot.healthScore.totalScore,
      containsDemoData: meta.containsDemoData,
      ...(meta.containsDemoData
        ? { demoWatermarkText: meta.disclaimer ?? "" }
        : {}),
    },
    [snapshot.healthScore.definition],
    meta.origin,
  );
}

function buildExecutiveSummary(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta, verdict } = input;
  const gaps = listNoDataMetrics(snapshot);

  const overall = buildOverallStatement(
    snapshot.healthScore,
    snapshot.supplier.name,
    windowLabel(meta.window),
  );

  const highlights = buildHighlights(snapshot.metrics);
  const risks = buildRisks(snapshot.metrics);
  const limitations = buildLimitations(
    gaps,
    snapshot.metrics,
    meta.containsDemoData,
  );

  const definitions = collectFromMetrics([
    ...highlights.flatMap((h) => h.metricIds),
    ...risks.flatMap((r) => r.metricIds),
    ...snapshot.healthScore.topIssues.map((t) => t.metricId),
  ]);

  return section(
    "executive_summary",
    "一、结论摘要",
    20,
    {
      verdict,
      verdictLabel: verdictLabel(verdict),
      highlights: [
        {
          text: overall,
          metricIds: [],
          evidence: [
            `综合得分 ${snapshot.healthScore.totalScore} 分（满分 100）`,
          ],
          severity: "info" as const,
        },
        ...highlights,
      ],
      risks,
      limitations,
    },
    definitions,
    meta.origin,
    limitations,
  );
}

function buildHealthScoreSection(
  input: BuildSectionsInput,
): ReportSectionUnion {
  const { snapshot, meta } = input;
  const { healthScore } = snapshot;

  const definitions = [
    healthScore.definition,
    ...healthScore.dimensions.flatMap((d) =>
      d.metricIds.map((id) => snapshot.metrics[id].definition),
    ),
  ];

  return section(
    "health_score",
    "二、综合健康度",
    30,
    {
      healthScore,
      radar: toRadarData(healthScore),
    },
    dedupeDefinitions(definitions),
    meta.origin,
    healthScore.definition.caveats,
  );
}

/** 展示分组排序权重：技术指标在前，与看板分组叙事一致 */
const GROUP_RANK: Record<MetricGroup, number> = { technical: 0, business: 1 };

/** 指标报告排序键：分组 → KPI 卡顺序（非 KPI 指标排尾）→ 指标 ID */
function metricReportRank(id: MetricId): [number, number, string] {
  const kpiIndex = KPI_METRIC_ORDER.indexOf(id);
  return [
    GROUP_RANK[METRIC_GROUPS[id]],
    kpiIndex === -1 ? Number.MAX_SAFE_INTEGER : kpiIndex,
    id,
  ];
}

function buildKpiSection(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta } = input;

  // 技术组在前、KPI 顺序优先；不再按域字母排序，避免报告分组与看板不一致
  const metricTable = (Object.keys(snapshot.metrics) as MetricId[])
    .map((id) => snapshot.metrics[id])
    .filter((m) => m.status !== "no_data")
    .sort((a, b) => {
      const rankA = metricReportRank(a.id);
      const rankB = metricReportRank(b.id);
      return (
        rankA[0] - rankB[0] ||
        rankA[1] - rankB[1] ||
        rankA[2].localeCompare(rankB[2])
      );
    });

  return section(
    "kpi_overview",
    "三、核心指标概览",
    40,
    {
      cards: snapshot.kpiCards,
      metricTable,
    },
    dedupeDefinitions(metricTable.map((m) => m.definition)),
    meta.origin,
  );
}

function buildFunnelSection(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta } = input;
  const { funnel } = snapshot;
  const bottleneck = findFunnelBottleneck(funnel);

  const firstStage = funnel.stages[0];
  const lastStage = funnel.stages[funnel.stages.length - 1];
  const firstLabel = firstStage?.label ?? "首环节";
  const lastLabel = lastStage?.label ?? "末环节";

  // 端点为 null 表示"已接通源未覆盖该阶段"，不得写成 0 次混入对外报告
  const endpointSummary =
    firstStage?.count === null ||
    lastStage?.count === null ||
    firstStage === undefined ||
    lastStage === undefined
      ? `链路整体转化：${firstLabel} → ${lastLabel} 的部分环节无已接通数据源覆盖，暂不可得。`
      : `链路整体转化：${formatCount(firstStage.count)} 次${firstLabel} → ${formatCount(lastStage.count)} 次${lastLabel}。`;

  return section(
    "conversion_funnel",
    "四、全链路转化漏斗",
    50,
    {
      funnel,
      bottleneckLabel: bottleneck.label,
      ...(bottleneck.key ? { bottleneckKey: bottleneck.key } : {}),
    },
    dedupeDefinitions(funnel.stages.map((s) => s.definition)),
    meta.origin,
    [endpointSummary, `主要卡点：${bottleneck.label}。`],
  );
}

function buildTrendSection(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta } = input;

  const annotations = snapshot.trends
    .map((series) => {
      const points = series.points.filter((p) => p.value !== null);
      if (points.length < 2) return null;

      const first = points[0].value as number;
      const last = points[points.length - 1].value as number;
      const direction = last > first ? "上行" : last < first ? "下行" : "持平";

      const worst = points.reduce((acc, p) => {
        const value = p.value as number;
        const accValue = acc.value as number | null;
        if (accValue === null) return p;
        return series.definition.direction === "higher_is_better"
          ? value < accValue
            ? p
            : acc
          : value > accValue
            ? p
            : acc;
      }, points[0]);

      return {
        seriesMetricId: series.metricId,
        text: `${series.definition.name}在窗口内整体${direction}，最差点出现在 ${worst.label}（${series.points.find((p) => p.label === worst.label)?.value ?? "—"}）。`,
        date: worst.date,
      };
    })
    .filter((a): a is NonNullable<typeof a> => a !== null);

  return section(
    "trend_analysis",
    "五、趋势分析",
    60,
    {
      series: snapshot.trends,
      annotations,
    },
    dedupeDefinitions(snapshot.trends.map((s) => s.definition)),
    meta.origin,
    [
      `趋势按${snapshot.window.granularity}粒度分桶，空桶以断点呈现，不做插值。`,
    ],
  );
}

function buildErrorDistributionSection(
  input: BuildSectionsInput,
): ReportSectionUnion {
  const { snapshot, meta } = input;
  const { errorDistribution } = snapshot;

  const paretoConclusion = buildParetoConclusion(
    errorDistribution.rows,
    errorDistribution.totalCount,
    errorDistribution.paretoCutCount,
    errorDistribution.paretoThreshold,
  );

  return section(
    "error_distribution",
    "六、失败与不准原因分布",
    70,
    {
      distribution: errorDistribution,
      paretoConclusion,
    },
    [errorDistribution.definition],
    meta.origin,
    [paretoConclusion],
  );
}

function buildRiskSection(input: BuildSectionsInput): ReportSectionUnion {
  const { snapshot, meta } = input;

  const items = buildRiskItems(snapshot);

  // 归属诊断：把"谁的问题"显式写进报告，避免复盘会上各说各话
  const diagnosticsMetrics: MetricId[] = [
    "supplier_side_fail_share",
    "pending_investigation_share",
  ];

  const diagnostics = diagnosticsMetrics
    .map((id) => snapshot.metrics[id])
    .filter((m): m is MetricValue => Boolean(m))
    .map((m) => ({
      label: m.definition.name,
      status: m.displayValue,
      ...(m.status === "no_data"
        ? { detail: "统计窗口内无失败与不准事件记录" }
        : m.definition.formula
          ? { detail: m.definition.formula }
          : {}),
    }));

  return section(
    "risk_and_collaboration",
    "七、风险与协同诊断",
    80,
    {
      items,
      ...(diagnostics.length > 0 ? { diagnostics } : {}),
    },
    dedupeDefinitions([
      ...items.flatMap((item) =>
        item.metricIds.map((id) => snapshot.metrics[id].definition),
      ),
      ...diagnosticsMetrics.map((id) => snapshot.metrics[id].definition),
    ]),
    meta.origin,
  );
}

function buildImprovementSection(
  input: BuildSectionsInput,
): ReportSectionUnion {
  const { snapshot, meta } = input;

  const actions = buildImprovementActions(snapshot);

  return section(
    "improvement_actions",
    "八、改进行动建议",
    90,
    {
      actions,
      ruleNote:
        "行动建议由系统按固定规则从健康度扣分项与风险指标生成：critical/risk 级指标产出 P0/P1 行动，watch 级产出 P2 行动；目标值取该指标口径中的 healthy 阈值。",
    },
    dedupeDefinitions(
      actions.flatMap((a) =>
        a.metricIds.map((id) => snapshot.metrics[id].definition),
      ),
    ),
    meta.origin,
  );
}

function buildDefinitionsAppendix(
  input: BuildSectionsInput,
): ReportSectionUnion {
  const { snapshot, meta } = input;

  const definitions = dedupeDefinitions(
    (Object.keys(snapshot.metrics) as MetricId[]).map(
      (id) => snapshot.metrics[id].definition,
    ),
  );

  return section(
    "metric_definitions_appendix",
    "附录 A、指标口径说明",
    100,
    { definitions },
    definitions,
    meta.origin,
    [
      `口径版本：${meta.origin.schemaVersion ?? "未标注"}。跨口径版本的分数与比率不可直接比较。`,
    ],
  );
}

function buildProvenanceAppendix(
  input: BuildSectionsInput,
): ReportSectionUnion {
  const { snapshot, dataset, meta } = input;

  const sources =
    dataset?.sources.map((s) => ({
      sourceId: s.tool.sourceId,
      server: s.tool.server,
      tool: s.tool.tool,
      schemaVersion: s.tool.schemaVersion,
      status: s.status,
      received: s.stats.received,
      accepted: s.stats.accepted,
      rejected: s.stats.rejected,
      ...(s.origin.fetchedAt ? { fetchedAt: s.origin.fetchedAt } : {}),
    })) ?? [];

  const cleanups =
    dataset?.records.flatMap((r) => r.cleanups ?? []).slice(0, 200) ?? [];

  const gaps = listNoDataMetrics(snapshot);

  return section(
    "data_provenance_appendix",
    "附录 B、数据来源与清洗记录",
    110,
    {
      sources,
      cleanups,
      conflicts: dataset?.conflicts ?? [],
      gaps,
    },
    [],
    meta.origin,
    [
      `共接入 ${sources.length} 个数据源，其中成功 ${sources.filter((s) => s.status === "ok").length} 个、降级 ${sources.filter((s) => s.status === "degraded").length} 个、失败 ${sources.filter((s) => s.status === "failed").length} 个。`,
      gaps.length > 0
        ? `${gaps.length} 项指标无有效数据，明细见本节缺口列表。`
        : "本期无数据缺口。",
    ],
  );
}

/** 按指标 ID 收集口径（口径注册表是唯一来源） */
function collectFromMetrics(ids: MetricId[]): MetricDefinition[] {
  return dedupeDefinitions(ids.map((id) => getMetricDefinition(id)));
}

/** 口径去重（按 code），保证附录不重复列同一指标 */
export function dedupeDefinitions(
  definitions: MetricDefinition[],
): MetricDefinition[] {
  const seen = new Map<string, MetricDefinition>();
  for (const definition of definitions) {
    if (definition && !seen.has(definition.code)) {
      seen.set(definition.code, definition);
    }
  }
  return [...seen.values()];
}
