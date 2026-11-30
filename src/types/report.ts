import type { DataOrigin, ISODateTime } from "./common";
import type {
  ErrorDistributionModel,
  FunnelModel,
  HealthScoreModel,
  KpiCardModel,
  MetricDefinition,
  MetricId,
  MetricValue,
  TrendSeriesModel,
} from "./metrics";
import type { SupplierQuery, TimeWindow } from "./query";
import type { AdaptedDataset, FieldCleanup } from "./mcp";

/**
 * 报告模型：《供应商体检报告》的数据结构与导出契约。
 *
 * 关键点：
 * 1. 报告是"可复现文档"——必须完整记录查询参数、口径版本、数据来源与生成时间；
 * 2. 报告不含任何新计算：所有数字来自 SupplierMetricSnapshot，
 *    报告层只做选择、排序、渲染与措辞映射；
 * 3. 演示数据必须在报告封面与每个受影响的章节显式标注。
 */

/** 报告导出格式 */
export type ReportFormat = "markdown" | "print_html" | "pdf";

/** 报告章节 ID */
export type ReportSectionId =
  | "cover"
  | "executive_summary"
  | "health_score"
  | "kpi_overview"
  | "conversion_funnel"
  | "trend_analysis"
  | "error_distribution"
  | "risk_and_collaboration"
  | "improvement_actions"
  | "metric_definitions_appendix"
  | "data_provenance_appendix";

/** 报告结论级别 */
export type ReportVerdict =
  "pass" | "conditional_pass" | "needs_improvement" | "critical";

/** 报告元信息 */
export interface ReportMeta {
  /** 报告唯一 ID */
  id: string;
  /** 报告标题，默认 `供应商体检报告 - {供应商名称}（{编码}）` */
  title: string;
  /** 模板版本号，口径或结构调整时递增 */
  templateVersion: string;
  /** 生成时间 */
  generatedAt: ISODateTime;
  /** 生成人（内部账号），缺省为当前登录用户 */
  generatedBy?: string;
  /** 生成工具标识，如 `supplier-health-check@0.1.0` */
  generator: string;
  /** 统计窗口 */
  window: TimeWindow;
  /** 复现本次报告所需的完整查询参数 */
  query: SupplierQuery;
  /** 数据来源汇总 */
  origin: DataOrigin;
  /** 是否含演示数据；true 时封面必须打出醒目水印文案 */
  containsDemoData: boolean;
  /** 密级/分发范围，如 `内部` / `可与供应商共享` */
  distribution?: string;
  /** 免责声明 */
  disclaimer?: string;
}

/**
 * 报告章节的通用外壳。
 *
 * TId 必须是字面量章节 ID：这样 `ReportSectionUnion` 才是可辨识联合，
 * 渲染/导出层可以直接 `switch (section.id)` 收窄出对应的 payload 类型，
 * 避免用 `as` 断言绕过类型检查。
 */
export interface ReportSection<TId extends ReportSectionId> {
  /** 章节 ID（字面量，作为联合类型的判别字段） */
  id: TId;
  /** 章节标题（中文） */
  title: string;
  /** 章节在报告中的顺序 */
  order: number;
  /** 是否纳入导出（用户可在预览里勾选） */
  included: boolean;
  /** 章节正文数据 */
  payload: ReportSectionPayloadMap[TId];
  /** 本章节引用的指标口径，导出附录时去重合并 */
  referencedDefinitions: MetricDefinition[];
  /** 本章节数据来源；含 demo 时渲染 [演示数据] 标记 */
  origin: DataOrigin;
  /** 章节级备注/局限说明 */
  notes?: string[];
}

/** 封面章节 */
export interface CoverSectionPayload {
  supplierCode: string;
  supplierName: string;
  windowLabel: string;
  verdict: ReportVerdict;
  verdictLabel: string;
  totalScore: number;
  containsDemoData: boolean;
  demoWatermarkText?: string;
}

/** 结论摘要章节 */
export interface ExecutiveSummaryPayload {
  verdict: ReportVerdict;
  verdictLabel: string;
  /** 摘要要点，每条都必须能追溯到具体指标 */
  highlights: SummaryPoint[];
  /** 主要风险 */
  risks: SummaryPoint[];
  /** 数据局限声明 */
  limitations: string[];
}

/** 摘要要点：结论 + 支撑数字 */
export interface SummaryPoint {
  /** 结论文案，由 utils/report/verdict 基于确定性规则生成 */
  text: string;
  /** 关联指标 */
  metricIds: MetricId[];
  /** 已格式化的支撑数据，如 "合格率 96.2%（环比 +1.4pp）" */
  evidence: string[];
  /** 严重度，用于排序与着色 */
  severity: "info" | "watch" | "risk" | "critical";
}

/** 健康度章节 */
export interface HealthScoreSectionPayload {
  healthScore: HealthScoreModel;
  /** 雷达图数据（由 utils 从 dimensions 派生） */
  radar: { label: string; score: number; max: number }[];
}

/** KPI 章节 */
export interface KpiSectionPayload {
  cards: KpiCardModel[];
  /** 全部指标明细表 */
  metricTable: MetricValue[];
}

/** 漏斗章节 */
export interface FunnelSectionPayload {
  funnel: FunnelModel;
  /** 卡点结论，由确定性规则生成 */
  bottleneckLabel: string;
  bottleneckKey?: string;
}

/** 趋势章节 */
export interface TrendSectionPayload {
  series: TrendSeriesModel[];
  /** 每个序列的拐点/异常说明（确定性规则生成） */
  annotations: { seriesMetricId: MetricId; text: string; date?: string }[];
}

/** 错误分布章节 */
export interface ErrorDistributionSectionPayload {
  distribution: ErrorDistributionModel;
  /** 主因结论文案 */
  paretoConclusion: string;
}

/** 风险与协同诊断章节 */
export interface RiskSectionPayload {
  /** 风险条目 */
  items: RiskItem[];
  /** 归属方诊断：失败与不准原因在供应商侧 / 我方侧 / 待排查之间的分布 */
  diagnostics?: { label: string; status: string; detail?: string }[];
}

/** 风险条目 */
export interface RiskItem {
  /** 风险标题 */
  title: string;
  /** 风险描述 */
  description: string;
  /** 等级 */
  level: "low" | "medium" | "high" | "critical";
  /** 关联指标 */
  metricIds: MetricId[];
  /** 判定依据（数字证据） */
  evidence: string[];
}

/** 改进行动章节 */
export interface ImprovementAction {
  id: string;
  /** 行动描述，基于确定性规则从 topIssues 生成模板文案 */
  action: string;
  /** 关联指标 */
  metricIds: MetricId[];
  /** 优先级 */
  priority: "P0" | "P1" | "P2";
  /** 建议负责方 */
  owner?: string;
  /** 协同方：该行动应由供应商侧、我方侧还是双方共同推进 */
  party?: "supplier" | "platform" | "both";
  /** 建议完成期限（日期字符串） */
  dueBy?: string;
  /** 预期改善目标文案，如"合格率回升至 ≥ 98%" */
  target?: string;
}

/** 改进行动章节 payload */
export interface ImprovementSectionPayload {
  actions: ImprovementAction[];
  /** 行动生成规则说明（保证可解释） */
  ruleNote: string;
}

/** 口径附录 payload */
export interface DefinitionsAppendixPayload {
  definitions: MetricDefinition[];
}

/** 数据溯源附录 payload */
export interface ProvenanceAppendixPayload {
  /** 参与本次报告的数据源 */
  sources: {
    sourceId: string;
    server: string;
    tool: string;
    schemaVersion: string;
    status: "ok" | "degraded" | "failed";
    received: number;
    accepted: number;
    rejected: number;
    fetchedAt?: string;
  }[];
  /** 清洗动作汇总（来自 AdaptedDataset） */
  cleanups: FieldCleanup[];
  /** 跨源冲突与采信规则 */
  conflicts: AdaptedDataset["conflicts"];
  /** 缺失数据说明 */
  gaps: { metricId: MetricId; reason: string }[];
}

/**
 * 章节 ID → payload 类型映射。
 * 新增章节时必须同时补齐 `ReportSectionId` 与此处，否则编译不通过。
 */
export interface ReportSectionPayloadMap {
  cover: CoverSectionPayload;
  executive_summary: ExecutiveSummaryPayload;
  health_score: HealthScoreSectionPayload;
  kpi_overview: KpiSectionPayload;
  conversion_funnel: FunnelSectionPayload;
  trend_analysis: TrendSectionPayload;
  error_distribution: ErrorDistributionSectionPayload;
  risk_and_collaboration: RiskSectionPayload;
  improvement_actions: ImprovementSectionPayload;
  metric_definitions_appendix: DefinitionsAppendixPayload;
  data_provenance_appendix: ProvenanceAppendixPayload;
}

/**
 * 报告章节联合类型（由映射分发，天然穷尽全部章节 ID）。
 */
export type ReportSectionUnion = {
  [TId in ReportSectionId]: ReportSection<TId>;
}[ReportSectionId];

/**
 * 编译期断言：`ReportSectionId` 与 `ReportSectionPayloadMap` 必须一一对应。
 * 任一侧漏加章节时，本类型不再是 `true`，`ExpectSectionMapExhaustive` 即报错。
 */
type Expect<T extends true> = T;

type IsExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type ExpectSectionMapExhaustive = Expect<
  IsExact<ReportSectionId, keyof ReportSectionPayloadMap>
>;

/**
 * 《供应商体检报告》完整模型。
 * 由 utils/report/buildReport 从 SupplierMetricSnapshot 确定性生成。
 */
export interface HealthReportModel {
  meta: ReportMeta;
  sections: ReportSectionUnion[];
  /** 结论级别（冗余存放，便于列表页快速渲染） */
  verdict: ReportVerdict;
  /** 综合得分（冗余存放） */
  totalScore: number;
}

/** 报告导出选项 */
export interface ReportExportOptions {
  format: ReportFormat;
  /** 是否包含口径附录（对外复盘建议包含） */
  includeDefinitionsAppendix?: boolean;
  /** 是否包含数据溯源附录（对外建议关闭或脱敏） */
  includeProvenanceAppendix?: boolean;
  /** 对外版本：隐藏内部负责人、密级等字段 */
  externalAudience?: boolean;
  /** 文件名，缺省由 utils 按 `供应商编码_体检报告_窗口` 生成 */
  fileName?: string;
  /** PDF 打印视图纸张 */
  pageSize?: "a4" | "letter";
  /** 是否强制保留演示数据水印 */
  forceDemoWatermark?: boolean;
}

/** 报告导出结果 */
export interface ReportExportResult {
  format: ReportFormat;
  fileName: string;
  /** Markdown / HTML 文本内容（PDF 走打印视图，不返回文本） */
  content?: string;
  /** 字节数 */
  byteLength: number;
  /** 是否包含演示数据水印 */
  containsDemoData: boolean;
  exportedAt: ISODateTime;
}
