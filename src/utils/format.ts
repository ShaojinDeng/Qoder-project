import type {
  AdapterError,
  FailureStage,
  HealthLevel,
  ImprovementAction,
  MetricValue,
  MetricValueKind,
  NullableNumber,
  OwnershipParty,
  ReportVerdict,
} from "@/types";
import { round } from "./math";

/**
 * 展示格式化（确定性）。
 *
 * 规范：
 * - MetricValue.displayValue 一律由本模块生成，组件直接使用，不得二次拼装；
 * - null（无数据）统一渲染为 `—`，绝不渲染为 `0`；
 * - 小数位数按 MetricValueKind 固定，保证同列数字对齐可比。
 */

/** 无数据占位符 */
export const NO_DATA_TEXT = "—";

/** 各取值类型的默认小数位 */
const KIND_DECIMALS: Record<MetricValueKind, number> = {
  ratio: 2,
  percent: 1,
  count: 0,
  duration_days: 1,
  duration_hours: 1,
  duration_ms: 0,
  currency_cny: 0,
  score: 1,
};

const zhNumber = (decimals: number) =>
  new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

/** 变化量的单位后缀（百分点类指标单独用 pp） */
const UNIT_SUFFIXES: Record<MetricValueKind, string> = {
  ratio: "",
  percent: "",
  count: "",
  duration_days: " 天",
  duration_hours: " 小时",
  duration_ms: " ms",
  currency_cny: " 元",
  score: "",
};

/** 按类型格式化数值 */
export function formatMetricValue(
  value: NullableNumber,
  kind: MetricValueKind,
): string {
  if (value === null || !Number.isFinite(value)) return NO_DATA_TEXT;

  const decimals = KIND_DECIMALS[kind];

  switch (kind) {
    case "percent":
      return `${zhNumber(decimals).format(round(value, decimals))}%`;
    case "ratio":
      // 比率以小数存储，展示时转为百分比
      return `${zhNumber(decimals).format(round(value * 100, decimals))}%`;
    case "currency_cny":
      return formatCurrency(value);
    case "count":
      return zhNumber(0).format(Math.round(value));
    case "duration_days":
      return `${zhNumber(decimals).format(round(value, decimals))} 天`;
    case "duration_hours":
      return `${zhNumber(decimals).format(round(value, decimals))} 小时`;
    case "duration_ms":
      return `${zhNumber(0).format(Math.round(value))} ms`;
    case "score":
      return zhNumber(decimals).format(round(value, decimals));
    default:
      return zhNumber(decimals).format(round(value, decimals));
  }
}

/** 人民币金额：自动选择 元/万元/亿元 */
export function formatCurrency(amount: number): string {
  if (!Number.isFinite(amount)) return NO_DATA_TEXT;

  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";

  if (abs >= 1_0000_0000) {
    return `${sign}${zhNumber(2).format(round(abs / 1_0000_0000, 2))} 亿元`;
  }
  if (abs >= 1_0000) {
    return `${sign}${zhNumber(2).format(round(abs / 1_0000, 2))} 万元`;
  }
  return `${sign}${zhNumber(2).format(round(abs, 2))} 元`;
}

/** 整数计数（带千分位） */
export function formatCount(value: NullableNumber): string {
  if (value === null || !Number.isFinite(value)) return NO_DATA_TEXT;
  return zhNumber(0).format(Math.round(value));
}

/** 占比：小数 → 百分比文本 */
export function formatPercent(value: NullableNumber, decimals = 1): string {
  if (value === null || !Number.isFinite(value)) return NO_DATA_TEXT;
  return `${zhNumber(decimals).format(round(value * 100, decimals))}%`;
}

/**
 * 变化量文本，带方向符号。
 * 百分点类指标（percent / ratio）用 pp，其余按原单位。
 */
export function formatDelta(metric: MetricValue): string {
  const comparison = metric.comparison;
  if (!comparison || comparison.delta === null) return NO_DATA_TEXT;

  const { kind } = metric.definition;
  const isPercentagePoint = kind === "percent" || kind === "ratio";
  const decimals = KIND_DECIMALS[kind];
  // ratio 以小数存储（0.962），换算成百分点后再展示
  const magnitude =
    kind === "ratio" ? comparison.delta * 100 : comparison.delta;
  const formatted = zhNumber(decimals).format(
    round(Math.abs(magnitude), decimals),
  );
  const unit = isPercentagePoint ? "pp" : UNIT_SUFFIXES[kind];

  const sign = magnitude > 0 ? "+" : magnitude < 0 ? "-" : "";
  if (magnitude === 0) return `${formatted}${unit}`;

  return `${sign}${formatted}${unit}`;
}

/** 变化率文本，如 `+12.3%` */
export function formatDeltaRate(value: NullableNumber): string {
  if (value === null || !Number.isFinite(value)) return NO_DATA_TEXT;
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${zhNumber(1).format(round(Math.abs(value) * 100, 1))}%`;
}

/** 健康度中文标签 */
export const HEALTH_LABELS: Record<HealthLevel, string> = {
  healthy: "健康",
  watch: "关注",
  risk: "风险",
  critical: "严重",
  no_data: "无数据",
};

/** 健康度对应的 Tailwind 文本色类（颜色令牌见 index.css） */
export const HEALTH_TEXT_CLASSES: Record<HealthLevel, string> = {
  healthy: "text-status-healthy",
  watch: "text-status-watch",
  risk: "text-status-risk",
  critical: "text-status-critical",
  no_data: "text-status-nodata",
};

/** 健康度对应的背景色类 */
export const HEALTH_BG_CLASSES: Record<HealthLevel, string> = {
  healthy: "bg-status-healthy",
  watch: "bg-status-watch",
  risk: "bg-status-risk",
  critical: "bg-status-critical",
  no_data: "bg-status-nodata",
};

/** 健康度对应的十六进制色值（ECharts 使用，取自 index.css 令牌） */
export const HEALTH_COLORS: Record<HealthLevel, string> = {
  healthy: "#089754",
  watch: "#b58900",
  risk: "#dc6803",
  critical: "#d92d20",
  no_data: "#98a2b3",
};

/** 报告结论中文标签 */
export const VERDICT_LABELS: Record<ReportVerdict, string> = {
  pass: "通过",
  conditional_pass: "有条件通过",
  needs_improvement: "待改进",
  critical: "严重风险",
};

/** 归属方中文标签：用于失败分布表与协同建议 */
export const OWNERSHIP_LABELS: Record<OwnershipParty, string> = {
  supplier: "供应商侧",
  platform: "我方侧",
  pending: "待排查",
};

/** 链路阶段中文标签 */
export const FAILURE_STAGE_LABELS: Record<FailureStage, string> = {
  search: "查价",
  price_verify: "验价",
  order: "下单",
};

/** 改进行动的协同方中文标签 */
export const ACTION_PARTY_LABELS: Record<
  NonNullable<ImprovementAction["party"]>,
  string
> = {
  supplier: "供应商侧",
  platform: "我方侧",
  both: "双方协同",
};

/**
 * 失败源清单：按 `source（code）` 归并去重，重复项以 ×N 标注次数。
 *
 * 开启环比时同一数据源会因当前期与对比期各失败一次，平铺会让降级横幅
 * 出现成对重复条目，读起来像两个不同的源。这里保持 Map 插入顺序，
 * 输出确定且不含冗余。
 */
export function formatFailedSources(errors: AdapterError[]): string[] {
  const counts = new Map<string, number>();

  for (const error of errors) {
    const key = `${error.source ?? "unknown"}（${error.code}）`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts.entries()].map(([key, count]) =>
    count > 1 ? `${key} ×${count}` : key,
  );
}

/** 样本量提示：低于阈值时提示置信度 */
export function formatSampleSize(
  sampleSize: NullableNumber,
  minSample?: number,
): { text: string; lowConfidence: boolean } {
  if (sampleSize === null || !Number.isFinite(sampleSize)) {
    return { text: NO_DATA_TEXT, lowConfidence: true };
  }

  const text = `n=${zhNumber(0).format(Math.round(sampleSize))}`;
  const lowConfidence = minSample !== undefined && sampleSize < minSample;

  return { text, lowConfidence };
}

/** 报告文件名：供应商编码_体检报告_起_止 */
export function buildReportFileName(
  supplierCode: string,
  start: string,
  end: string,
  extension: string,
): string {
  const safeCode = supplierCode.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 32);
  return `${safeCode}_供应商体检报告_${start}_${end}.${extension}`;
}
