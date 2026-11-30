import type { DataOrigin, DataProvenance } from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";

/**
 * 演示数据标记的唯一来源。
 *
 * 规范（SPEC.md）：
 * - 组件与报告只允许使用 `DEMO_DATA_TAG` 渲染演示标记，
 *   禁止在 JSX / Markdown 模板里散写 "[演示数据]" 字面量；
 * - 判断是否为演示数据一律走 `isDemoOrigin()`，不要比较字符串。
 */
export const DEMO_DATA_TAG = "[演示数据]";

/** 演示数据水印文案（报告封面使用） */
export const DEMO_WATERMARK_TEXT =
  "[演示数据] 本报告由演示数据生成，数字不具备业务效力，不可用于对外结论。";

/** 演示数据源 ID */
export const DEMO_SOURCE_ID = "mock_local" as const;

/** 构造演示数据来源标记 */
export function createDemoOrigin(
  fetchedAt: string,
  extra?: Partial<DataOrigin>,
): DataOrigin {
  return {
    provenance: "demo",
    source: `mock:${DEMO_SOURCE_ID}`,
    fetchedAt,
    demoTag: DEMO_DATA_TAG,
    schemaVersion: METRIC_SCHEMA_VERSION,
    ...extra,
  };
}

/** 构造真实数据来源标记 */
export function createRealOrigin(
  source: string,
  fetchedAt: string,
  extra?: Partial<DataOrigin>,
): DataOrigin {
  return {
    provenance: "real",
    source,
    fetchedAt,
    schemaVersion: METRIC_SCHEMA_VERSION,
    ...extra,
  };
}

/** 是否演示数据 */
export function isDemoOrigin(origin: DataOrigin | undefined): boolean {
  return origin?.provenance === "demo" || origin?.provenance === "mixed";
}

/**
 * 合并多个来源标记为整体来源。
 * 规则：任一为 demo → mixed（若全为 demo 则 demo）；全为 real → real。
 */
export function mergeOrigins(origins: (DataOrigin | undefined)[]): DataOrigin {
  const present = origins.filter((o): o is DataOrigin => Boolean(o));
  if (present.length === 0) {
    return { provenance: "demo", demoTag: DEMO_DATA_TAG };
  }

  const provenances = new Set<DataProvenance>(present.map((o) => o.provenance));
  const hasDemo = provenances.has("demo");
  const hasReal = provenances.has("real");

  let provenance: DataProvenance;
  if (hasDemo && hasReal) provenance = "mixed";
  else if (hasDemo) provenance = "demo";
  else if (present.some((o) => o.provenance === "mixed")) provenance = "mixed";
  else provenance = "real";

  const demoSources = present.filter((o) => o.provenance === "demo");

  return {
    provenance,
    source: present
      .map((o) => o.source)
      .filter((s): s is string => Boolean(s))
      .join(", "),
    fetchedAt: present
      .map((o) => o.fetchedAt)
      .filter((t): t is string => Boolean(t))
      .sort()
      .at(-1),
    demoTag: provenance === "real" ? undefined : DEMO_DATA_TAG,
    schemaVersion:
      demoSources[0]?.schemaVersion ??
      present[0].schemaVersion ??
      METRIC_SCHEMA_VERSION,
  };
}
