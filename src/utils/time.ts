import type {
  ISODate,
  TimeGranularity,
  TimeWindow,
  TimeWindowPreset,
} from "@/types";

/**
 * 时间窗口与分桶工具（确定性）。
 *
 * 约定：
 * - 所有日期以 `YYYY-MM-DD` 字符串按 UTC 解析，避免本地时区导致跨日错账；
 * - 展示时区由 TimeWindow.timezone 决定，仅影响分桶标签；
 * - 不依赖 Date.now()：调用方传入"今天"，保证可测试、可复现。
 */

const DAY_MS = 86_400_000;

/**
 * 默认统计时区。
 *
 * 酒店分销的"归属日"必须显式声明时区，否则跨日链路会算错账。
 * 缺省为 UTC+8（Asia/Shanghai）；调用方可通过 TimeWindow.timezone 覆盖。
 */
export const DEFAULT_TIMEZONE = "Asia/Shanghai";

/** 解析为 UTC 零点 */
export function parseDate(date: ISODate): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** 格式化为 YYYY-MM-DD */
export function formatDate(date: Date): ISODate {
  return date.toISOString().slice(0, 10);
}

/** 加 n 天 */
export function addDays(date: ISODate, days: number): ISODate {
  return formatDate(new Date(parseDate(date).getTime() + days * DAY_MS));
}

/** 加 n 月（按日历月，溢出时夹到月末） */
export function addMonths(date: ISODate, months: number): ISODate {
  const base = parseDate(date);
  const target = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + months, 1),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(base.getUTCDate(), lastDay));
  return formatDate(target);
}

/** 窗口天数（含首尾） */
export function windowDays(window: TimeWindow): number {
  const diff =
    parseDate(window.end).getTime() - parseDate(window.start).getTime();
  return Math.max(0, Math.round(diff / DAY_MS) + 1);
}

/** 校验窗口合法性 */
export function isValidWindow(window: TimeWindow): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(window.start)) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(window.end)) return false;
  if (Number.isNaN(parseDate(window.start).getTime())) return false;
  if (Number.isNaN(parseDate(window.end).getTime())) return false;
  return window.start <= window.end;
}

/**
 * 由预设构造窗口。
 * `today` 必须由调用方传入（通常来自查询发起时刻），以保证确定性。
 */
export function createWindowFromPreset(
  preset: TimeWindowPreset,
  today: ISODate,
  granularity?: TimeGranularity,
): TimeWindow {
  const end = today;

  switch (preset) {
    case "last_7d":
      return buildWindow(addDays(end, -6), end, preset, granularity ?? "day");
    case "last_30d":
      return buildWindow(addDays(end, -29), end, preset, granularity ?? "day");
    case "last_90d":
      return buildWindow(addDays(end, -89), end, preset, granularity ?? "week");
    case "last_12m":
      return buildWindow(
        addMonths(end, -11),
        end,
        preset,
        granularity ?? "month",
      );
    case "ytd":
      return buildWindow(
        `${end.slice(0, 4)}-01-01`,
        end,
        preset,
        granularity ?? "month",
      );
    case "custom":
      // custom 由调用方给出 start/end，这里退化为近 30 天
      return buildWindow(addDays(end, -29), end, preset, granularity ?? "day");
    default:
      return buildWindow(addDays(end, -29), end, "last_30d", "day");
  }
}

function buildWindow(
  start: ISODate,
  end: ISODate,
  preset: TimeWindowPreset,
  granularity: TimeGranularity,
): TimeWindow {
  return { start, end, granularity, preset, timezone: DEFAULT_TIMEZONE };
}

/**
 * 补齐窗口时区：外部传入（URL 参数 / 手工构造）的窗口可能缺省 timezone，
 * 统一在此按默认时区补全，避免下游各处各自兜底导致口径漂移。
 */
export function ensureWindowTimezone(window: TimeWindow): TimeWindow {
  return {
    ...window,
    timezone: window.timezone?.trim() || DEFAULT_TIMEZONE,
  };
}

/**
 * 上一个等长周期（用于环比）。
 * 规则：紧邻当前窗口之前、长度相同的窗口。
 */
export function previousWindow(window: TimeWindow): TimeWindow {
  const days = windowDays(window);
  const end = addDays(window.start, -1);
  const start = addDays(end, -(days - 1));
  return { ...window, start, end };
}

/** ISO 周号（ISO-8601：周一为一周开始，含首个周四的那周为第 1 周） */
export function isoWeekNumber(date: ISODate): { year: number; week: number } {
  const target = parseDate(date);
  const dayOfWeek = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayOfWeek);

  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((target.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7,
  );

  return { year: target.getUTCFullYear(), week };
}

/** 桶的起始日期：把任意日期对齐到其所属桶的第一天 */
export function bucketStart(
  date: ISODate,
  granularity: TimeGranularity,
): ISODate {
  switch (granularity) {
    case "day":
      return date;
    case "week": {
      // 对齐到周一
      const target = parseDate(date);
      const dayOfWeek = target.getUTCDay() || 7;
      return formatDate(new Date(target.getTime() - (dayOfWeek - 1) * DAY_MS));
    }
    case "month":
      return `${date.slice(0, 7)}-01`;
    case "quarter": {
      const month = Number(date.slice(5, 7));
      const quarterStartMonth = (Math.floor((month - 1) / 3) * 3 + 1)
        .toString()
        .padStart(2, "0");
      return `${date.slice(0, 4)}-${quarterStartMonth}-01`;
    }
    default:
      return date;
  }
}

/** 桶的展示标签 */
export function bucketLabel(
  date: ISODate,
  granularity: TimeGranularity,
): string {
  switch (granularity) {
    case "day":
      return date.slice(5);
    case "week": {
      const { year, week } = isoWeekNumber(date);
      return `${year}-W${String(week).padStart(2, "0")}`;
    }
    case "month":
      return date.slice(0, 7);
    case "quarter": {
      const month = Number(date.slice(5, 7));
      return `${date.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
    }
    default:
      return date;
  }
}

/**
 * 生成窗口内的全部桶（含空桶）。
 * 空桶必须保留，图表才能正确断点，而不是把缺失画成 0。
 */
export function enumerateBuckets(
  window: TimeWindow,
): { start: ISODate; label: string }[] {
  const { granularity } = window;
  const buckets: { start: ISODate; label: string }[] = [];
  const seen = new Set<ISODate>();

  let cursor = bucketStart(window.start, granularity);
  const end = window.end;

  // 上限保护：避免异常窗口导致死循环
  const maxIterations = 5000;
  let guard = 0;

  while (cursor <= end && guard < maxIterations) {
    if (!seen.has(cursor)) {
      seen.add(cursor);
      buckets.push({ start: cursor, label: bucketLabel(cursor, granularity) });
    }

    cursor =
      granularity === "month" || granularity === "quarter"
        ? bucketStart(
            addMonths(cursor, granularity === "quarter" ? 3 : 1),
            granularity,
          )
        : bucketStart(
            addDays(cursor, granularity === "week" ? 7 : 1),
            granularity,
          );
    guard += 1;
  }

  return buckets;
}

/** 窗口的中文标签，用于报告标题，如 `2026-08-01 ~ 2026-10-31（92 天）` */
export function windowLabel(window: TimeWindow): string {
  return `${window.start} ~ ${window.end}（${windowDays(window)} 天）`;
}

/** 粒度中文名 */
export const GRANULARITY_LABELS: Record<TimeGranularity, string> = {
  day: "按日",
  week: "按周",
  month: "按月",
  quarter: "按季度",
};

/** 预设中文名 */
export const PRESET_LABELS: Record<TimeWindowPreset, string> = {
  last_7d: "近 7 天",
  last_30d: "近 30 天",
  last_90d: "近 90 天",
  last_12m: "近 12 个月",
  ytd: "本年度至今",
  custom: "自定义",
};
