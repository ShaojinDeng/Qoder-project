/**
 * 确定性数学工具。
 *
 * 规范（SPEC.md）：
 * - 全部为纯函数，无随机、无时间依赖；
 * - "无数据" 与 "0" 严格区分：分母为 0 时返回 null，绝不返回 0；
 * - 比率统一以小数返回（0.962），百分比转换只在格式化层发生。
 */

import type { NullableNumber } from "@/types";

/** 默认小数位 */
export const DEFAULT_PRECISION = 4;

/** 安全除法：分母为 0 / 非有限时返回 null */
export function safeDivide(
  numerator: number,
  denominator: number,
): NullableNumber {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) {
    return null;
  }
  if (denominator === 0) return null;
  return numerator / denominator;
}

/** 比率：分子/分母，返回小数（0-1）；分母为 0 返回 null */
export function ratio(numerator: number, denominator: number): NullableNumber {
  return safeDivide(numerator, denominator);
}

/** PPM：缺陷数 / 总数 × 1e6；总数为 0 返回 null */
export function ppm(defects: number, total: number): NullableNumber {
  const base = safeDivide(defects, total);
  return base === null ? null : base * 1_000_000;
}

/** 四舍五入到指定小数位（使用 Number.EPSILON 修正浮点边界） */
export function round(value: number, precision = DEFAULT_PRECISION): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** precision;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** 夹到 [min, max] */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 求和；空数组返回 0 */
export function sum(values: number[]): number {
  return values.reduce((acc, v) => (Number.isFinite(v) ? acc + v : acc), 0);
}

/** 求均值；空数组返回 null（不是 0） */
export function mean(values: number[]): NullableNumber {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  return sum(finite) / finite.length;
}

/**
 * 加权均值：Σ(value×weight) / Σ(weight)。
 * 权重和为 0 时返回 null。
 */
export function weightedMean(
  pairs: { value: number; weight: number }[],
): NullableNumber {
  const valid = pairs.filter(
    (p) =>
      Number.isFinite(p.value) && Number.isFinite(p.weight) && p.weight > 0,
  );
  if (valid.length === 0) return null;

  const weightTotal = sum(valid.map((p) => p.weight));
  if (weightTotal === 0) return null;

  return sum(valid.map((p) => p.value * p.weight)) / weightTotal;
}

/** 中位数；空数组返回 null */
export function median(values: number[]): NullableNumber {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;

  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * 分位数（最近秩法，与 P95 口径说明一致）。
 *
 * rank = ⌈p × N⌉，取升序排列后第 rank 个样本；不做线性插值，
 * 保证同一组样本永远得到同一个分位值。
 * 空数组 / 越界的 p 返回 null（不用 0 兜底）。
 */
export function percentile(values: number[], p: number): NullableNumber {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  if (!Number.isFinite(p) || p <= 0 || p > 1) return null;

  const rank = Math.ceil(p * sorted.length);
  const index = Math.min(sorted.length, Math.max(1, rank)) - 1;
  return sorted[index] ?? null;
}

/** 标准差（总体）；样本不足 2 个返回 null */
export function stdDev(values: number[]): NullableNumber {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return null;

  const avg = sum(finite) / finite.length;
  const variance = sum(finite.map((v) => (v - avg) ** 2)) / finite.length;
  return Math.sqrt(variance);
}

/** 算术平均：用于域内多指标合并（无数据指标不计入分母） */
export function meanOfNullable(values: NullableNumber[]): NullableNumber {
  const present = values.filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );
  return present.length === 0 ? null : sum(present) / present.length;
}

/** 变化量：当前 - 上一周期；任一为 null 则 null */
export function delta(
  current: NullableNumber,
  previous: NullableNumber,
): NullableNumber {
  if (current === null || previous === null) return null;
  return current - previous;
}

/** 变化率：(当前 - 上一周期) / |上一周期|；上一周期为 0 或 null 时返回 null */
export function deltaRate(
  current: NullableNumber,
  previous: NullableNumber,
): NullableNumber {
  if (current === null || previous === null || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

/**
 * 归一化到 0-100 分。
 * 按指标方向处理：
 * - higher_is_better：value ≤ floor → 0，value ≥ ceiling → 100；
 * - lower_is_better：value ≥ floor → 0，value ≤ ceiling → 100。
 * value 为 null 返回 null（不参与打分）。
 */
export function normalizeToScore(
  value: NullableNumber,
  floor: number,
  ceiling: number,
  direction: "higher_is_better" | "lower_is_better",
): NullableNumber {
  if (value === null || !Number.isFinite(value)) return null;
  if (floor === ceiling) return value === ceiling ? 100 : 0;

  const normalized =
    direction === "higher_is_better"
      ? (value - floor) / (ceiling - floor)
      : (floor - value) / (floor - ceiling);

  return round(clamp(normalized, 0, 1) * 100, 2);
}

/** 百分比变化是否算"持平"：变化率绝对值小于该阈值视为 flat */
export const FLAT_EPSILON = 0.0005;
