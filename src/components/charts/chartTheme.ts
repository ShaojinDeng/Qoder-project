import type { HealthLevel } from "@/types";
import { HEALTH_COLORS } from "@/utils/format";

/**
 * 图表配色：颜色一律来自 `index.css` 的设计令牌。
 *
 * 规范（SPEC.md §8）：组件内禁止出现裸十六进制色值。
 * - 状态色直接用 `utils/format` 的 `HEALTH_COLORS`（与令牌同源）；
 * - 品牌色与中性色在运行时从 `:root` 的 CSS 变量读取，
 *   这样"改主题只改 index.css 一处"这条约束对图表同样成立。
 */

/** 读不到 CSS 变量时的兜底：沿用"无数据"中性色，不另造色值 */
const FALLBACK = HEALTH_COLORS.no_data;

/** 读取一个设计令牌的实际色值 */
export function readToken(variable: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return FALLBACK;
  }

  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(variable)
    .trim();

  return value.length > 0 ? value : FALLBACK;
}

/** 一次取齐图表需要的全部令牌，避免每个 option 重复读 DOM */
export interface ChartPalette {
  brand: string;
  brandDeep: string;
  brandSoft: string;
  action: string;
  actionDeep: string;
  actionSoft: string;
  actionLight: string;
  actionPale: string;
  navy: string;
  axisLine: string;
  axisLabel: string;
  splitLine: string;
  surface: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  health: Record<HealthLevel, string>;
}

export function readChartPalette(): ChartPalette {
  return {
    brand: readToken("--color-brand-500"),
    brandDeep: readToken("--color-brand-700"),
    brandSoft: readToken("--color-brand-300"),
    action: readToken("--color-action-500"),
    actionDeep: readToken("--color-action-700"),
    actionSoft: readToken("--color-action-300"),
    actionLight: readToken("--color-action-200"),
    actionPale: readToken("--color-action-100"),
    navy: readToken("--color-navy-900"),
    axisLine: readToken("--color-border"),
    axisLabel: readToken("--color-text-subtle"),
    splitLine: readToken("--color-border"),
    surface: readToken("--color-surface"),
    text: readToken("--color-text"),
    textMuted: readToken("--color-text-muted"),
    textSubtle: readToken("--color-text-subtle"),
    health: HEALTH_COLORS,
  };
}

/**
 * 多序列折线的取色顺序：官网交互色天蓝的深浅阶。
 *
 * 刻意只用同一色系的深浅，不做彩虹配色：同图最多三条序列，
 * 靠深浅与图例即可区分；品红与状态色留给品牌标识与健康语义专用。
 */
export function seriesColor(palette: ChartPalette, index: number): string {
  const ramp = [
    palette.actionDeep,
    palette.action,
    palette.actionSoft,
    palette.textSubtle,
  ];
  return ramp[index % ramp.length];
}

/**
 * 漏斗阶段的取色：官网天蓝由深到浅的六级渐变，
 * 与折线序列同色系，保证整页图表只有一套色族。
 */
export function funnelStageColors(
  palette: ChartPalette,
  count: number,
): string[] {
  const ramp = [
    palette.navy,
    palette.actionDeep,
    palette.action,
    palette.actionSoft,
    palette.actionLight,
    palette.actionPale,
  ];
  return Array.from({ length: count }, (_, index) => ramp[index % ramp.length]);
}

/** 浅色阶段上的标签需要深色文字，深色阶段用白字 */
export function isLightColor(hex: string): boolean {
  const value = hex.replace("#", "");
  if (value.length !== 6) return false;
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 168;
}
