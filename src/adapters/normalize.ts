import type {
  DataOrigin,
  DataConflict,
  FieldCleanup,
  FieldMapping,
  McpSourceId,
  NormalizedFields,
  NormalizedRecord,
  NormalizedRecordKind,
  UnknownRecord,
} from "@/types";

/**
 * 归一化器：把各 MCP / 后端源的原始响应，按 FieldMapping 转成 NormalizedRecord。
 *
 * 设计约束：
 * 1. 纯函数、无副作用、无随机、无 Date.now()，保证同一输入永远得到同一输出；
 * 2. 不做业务聚合（聚合在 utils/aggregate），这里只解决"字段名/单位/时区/枚举"四件事；
 * 3. 每一次字段级修正都记入 `cleanups`，供报告的数据溯源附录展示。
 */

/** 归一化单条记录的结果 */
export interface NormalizeResult {
  record: NormalizedRecord | null;
  cleanups: FieldCleanup[];
  /** 被丢弃的原因；null 表示成功 */
  rejectReason: string | null;
}

/** 按路径取值，支持 `a.b.c` 与 `a[0].b` */
export function getByPath(source: UnknownRecord, path: string): unknown {
  const segments = path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean);

  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as UnknownRecord)[segment];
  }
  return current;
}

/** 安全的数值转换：非有限数值一律返回 undefined，不静默变 0 */
export function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.replace(/[,，%\s]/g, "").trim();
    if (trimmed === "") return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * 日期归一化到 `YYYY-MM-DD`（按目标时区解释）。
 * 支持 ISO 字符串、epoch 秒/毫秒、`YYYY/MM/DD`、`YYYYMMDD`。
 * 解析失败返回 undefined，由调用方决定丢弃或降级。
 */
export function normalizeDate(
  value: unknown,
  format: string,
  timezone: string,
): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;

  const asNumber = toNumber(value);
  let date: Date | undefined;

  if (format === "epoch_ms" && asNumber !== undefined) {
    date = new Date(asNumber);
  } else if (format === "epoch_s" && asNumber !== undefined) {
    date = new Date(asNumber * 1000);
  } else if (typeof value === "string") {
    const compact = value.trim();
    if (/^\d{8}$/.test(compact)) {
      const y = compact.slice(0, 4);
      const m = compact.slice(4, 6);
      const d = compact.slice(6, 8);
      date = new Date(`${y}-${m}-${d}T00:00:00Z`);
    } else {
      date = new Date(compact.replace(/\//g, "-"));
    }
  } else if (value instanceof Date) {
    date = value;
  }

  if (!date || Number.isNaN(date.getTime())) return undefined;

  // 用 Intl 取目标时区的日历日，避免 UTC 偏移导致的跨日错账
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const pick = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";

  const y = pick("year");
  const m = pick("month");
  const d = pick("day");
  if (!y || !m || !d) return undefined;
  return `${y}-${m}-${d}`;
}

/** 字段映射所需的上下文 */
export interface NormalizeContext {
  mapping: FieldMapping;
  supplierCode: string;
  timezone: string;
  origin: DataOrigin;
  /** 统计窗口，用于越界过滤 */
  windowStart: string;
  windowEnd: string;
  /** 是否丢弃窗口外的记录，默认 true */
  dropOutsideWindow?: boolean;
}

/**
 * 归一化单条原始记录。
 */
export function normalizeRecord(
  raw: UnknownRecord,
  context: NormalizeContext,
): NormalizeResult {
  const { mapping, supplierCode, timezone, origin } = context;
  const cleanups: FieldCleanup[] = [];

  const occurredOn = normalizeDate(
    getByPath(raw, mapping.dateField),
    mapping.dateFormat,
    timezone,
  );

  if (!occurredOn) {
    return {
      record: null,
      cleanups,
      rejectReason: `日期字段 ${mapping.dateField} 无法解析`,
    };
  }

  if (mapping.dateFormat !== "YYYY-MM-DD") {
    cleanups.push({
      field: "occurredOn",
      action: "tz_shifted",
      from: String(getByPath(raw, mapping.dateField)),
      to: occurredOn,
      reason: `按 ${timezone} 时区统一为 YYYY-MM-DD`,
    });
  }

  const dropOutside = context.dropOutsideWindow ?? true;
  if (
    dropOutside &&
    (occurredOn < context.windowStart || occurredOn > context.windowEnd)
  ) {
    return {
      record: null,
      cleanups,
      rejectReason: `归属日期 ${occurredOn} 不在统计窗口内`,
    };
  }

  const fields: NormalizedFields = {};

  for (const [sourceField, targetField] of Object.entries(mapping.fields)) {
    const rawValue = getByPath(raw, sourceField);
    const numeric = toNumber(rawValue);

    if (numeric === undefined) {
      // 源字段缺失/非数值时跳过，不用 0 兜底
      if (rawValue !== undefined && rawValue !== null && rawValue !== "") {
        cleanups.push({
          field: targetField,
          action: "dropped",
          from: String(rawValue),
          reason: "源值无法解析为有限数值，已丢弃该字段",
        });
      }
      continue;
    }

    const factor = mapping.unitConversions?.[sourceField];
    const converted = factor === undefined ? numeric : numeric * factor;

    if (factor !== undefined && factor !== 1) {
      cleanups.push({
        field: targetField,
        action: "unit_converted",
        from: String(numeric),
        to: String(converted),
        reason: `按映射系数 ${factor} 换算为归一化单位`,
      });
    }

    if (sourceField !== targetField) {
      cleanups.push({
        field: targetField,
        action: "renamed",
        from: sourceField,
        to: targetField,
        reason: "字段名对齐",
      });
    }

    fields[targetField] = converted;
  }

  const dimensions: Record<string, string> = {};
  for (const [sourceField, targetKey] of Object.entries(
    mapping.dimensions ?? {},
  )) {
    const rawValue = getByPath(raw, sourceField);
    if (rawValue === null || rawValue === undefined) continue;

    const asString = String(rawValue);
    const enumMap = mapping.enumMappings?.[sourceField];
    const mapped = enumMap?.[asString];

    dimensions[targetKey] = mapped ?? asString;

    if (mapped !== undefined && mapped !== asString) {
      cleanups.push({
        field: "dimensions",
        action: "renamed",
        from: asString,
        to: mapped,
        reason: `${sourceField} 枚举值对齐`,
      });
    }
  }

  const refNo = pickRefNo(raw, mapping);

  // 统计权重：仅当映射显式声明 weightField 且能解析为正的有限数时写入，
  // 否则不设置该键（聚合层按 1 处理），避免 0 / NaN 污染计数
  const rawWeight = mapping.weightField
    ? toNumber(getByPath(raw, mapping.weightField))
    : undefined;
  const weight =
    rawWeight !== undefined && Number.isFinite(rawWeight) && rawWeight > 0
      ? rawWeight
      : undefined;

  const record: NormalizedRecord = {
    kind: mapping.kind,
    supplierCode,
    occurredOn,
    ...(refNo ? { refNo } : {}),
    fields,
    dimensions,
    origin,
    ...(weight === undefined ? {} : { weight }),
    ...(cleanups.length > 0 ? { cleanups } : {}),
  };

  return { record, cleanups, rejectReason: null };
}

/** 单据号候选字段名，仅在映射未显式声明 refNoField 时嗅探 */
const REF_NO_CANDIDATES = [
  "refNo",
  "po_no",
  "poNo",
  "order_no",
  "lot_no",
  "issue_no",
  "id",
] as const;

/** 取单据号：优先 mapping.refNoField，其次按常见字段名嗅探 */
function pickRefNo(
  raw: UnknownRecord,
  mapping: FieldMapping,
): string | undefined {
  const candidates = mapping.refNoField
    ? [mapping.refNoField, ...REF_NO_CANDIDATES]
    : [...REF_NO_CANDIDATES];

  for (const candidate of candidates) {
    const value = getByPath(raw, candidate);
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return undefined;
}

/** 批量归一化，并汇总清洗统计 */
export function normalizeRecords(
  rows: UnknownRecord[],
  context: NormalizeContext,
): {
  records: NormalizedRecord[];
  cleanups: FieldCleanup[];
  stats: {
    received: number;
    accepted: number;
    rejected: number;
    cleanups: number;
  };
  rejections: { index: number; reason: string }[];
} {
  const records: NormalizedRecord[] = [];
  const cleanups: FieldCleanup[] = [];
  const rejections: { index: number; reason: string }[] = [];

  rows.forEach((row, index) => {
    const result = normalizeRecord(row, context);
    cleanups.push(...result.cleanups);

    if (result.record) {
      records.push(result.record);
    } else if (result.rejectReason) {
      rejections.push({ index, reason: result.rejectReason });
    }
  });

  return {
    records,
    cleanups,
    rejections,
    stats: {
      received: rows.length,
      accepted: records.length,
      rejected: rows.length - records.length,
      cleanups: cleanups.length,
    },
  };
}

/** 按 kind 分组，供聚合函数按记录类型取数 */
export function groupByKind(
  records: NormalizedRecord[],
): Partial<Record<NormalizedRecordKind, NormalizedRecord[]>> {
  const grouped: Partial<Record<NormalizedRecordKind, NormalizedRecord[]>> = {};
  for (const record of records) {
    const bucket = grouped[record.kind] ?? [];
    bucket.push(record);
    grouped[record.kind] = bucket;
  }
  return grouped;
}

/**
 * 跨源冲突检测：同一 refNo + 同一字段在不同源出现不同数值时记录冲突。
 * 采信规则：primarySources 优先，其次取 receivedAt 较新者。
 */
export function detectConflicts(
  records: NormalizedRecord[],
  primarySources: string[],
): {
  resolved: NormalizedRecord[];
  conflicts: DataConflict[];
} {
  const byRef = new Map<string, NormalizedRecord[]>();

  for (const record of records) {
    if (!record.refNo) continue;
    const key = `${record.kind}:${record.refNo}`;
    const bucket = byRef.get(key) ?? [];
    bucket.push(record);
    byRef.set(key, bucket);
  }

  const conflicts: DataConflict[] = [];

  const resolved: NormalizedRecord[] = [];
  const consumed = new Set<NormalizedRecord>();

  for (const [, bucket] of byRef) {
    if (bucket.length === 1) {
      resolved.push(bucket[0]);
      consumed.add(bucket[0]);
      continue;
    }

    const ranked = [...bucket].sort((a, b) => {
      const aPrimary = primarySources.includes(a.origin.source ?? "") ? 0 : 1;
      const bPrimary = primarySources.includes(b.origin.source ?? "") ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return (b.origin.fetchedAt ?? "").localeCompare(a.origin.fetchedAt ?? "");
    });

    const winner = ranked[0];

    for (const field of Object.keys(
      winner.fields,
    ) as (keyof NormalizedFields)[]) {
      const distinct = new Map<number, string>();
      for (const record of ranked) {
        const value = record.fields[field];
        if (typeof value !== "number") continue;
        if (!distinct.has(value)) {
          distinct.set(value, record.origin.source ?? "unknown");
        }
      }

      if (distinct.size > 1) {
        conflicts.push({
          refNo: winner.refNo ?? "",
          field,
          values: [...distinct.entries()].map(([value, sourceId]) => ({
            sourceId: sourceId as McpSourceId,
            value,
          })),
          resolved: winner.fields[field] ?? 0,
          resolution: primarySources.includes(winner.origin.source ?? "")
            ? "prefer_primary_source"
            : "prefer_latest",
        });
      }
    }

    resolved.push(winner);
    for (const record of ranked) consumed.add(record);
  }

  for (const record of records) {
    if (!consumed.has(record)) resolved.push(record);
  }

  return { resolved, conflicts };
}
