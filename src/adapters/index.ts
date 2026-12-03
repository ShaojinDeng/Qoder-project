/**
 * 适配层统一出口。
 *
 * 页面/组件只允许从这里取数：
 *   const registry = createAdapterRegistry();
 *   const dataset = await fetchAdaptedDataset(registry, query);
 * 禁止在组件内直接 import 具体 adapter 或 mcpClient。
 */
export {
  createAdapterRegistry,
  fetchAdaptedDataset,
  listToolDescriptors,
  PRIMARY_SOURCES,
  type RegistryOptions,
} from "./registry";

export {
  createDefaultRegistryOptions,
  createSsSupplierDocumentOptions,
  getSsTransport,
  getSqlMcpTransport,
  IS_DEMO_MODE,
  SS_MCP_ENDPOINT,
  SQL_MCP_ENDPOINT,
} from "./envConfig";

export {
  METRIC_DEFINITIONS,
  DERIVED_DEFINITIONS,
  DOMAIN_LABELS,
  DOMAIN_WEIGHTS,
  GROUP_META,
  METRIC_GROUPS,
  ALL_METRIC_IDS,
  getMetricDefinition,
  getDerivedDefinition,
  getMetricIdsByDomain,
  isScoredMetric,
  type DerivedMetricKey,
} from "./metricDefinitions";

export {
  DEMO_DATA_TAG,
  DEMO_WATERMARK_TEXT,
  DEMO_SOURCE_ID,
  createDemoOrigin,
  createRealOrigin,
  isDemoOrigin,
  mergeOrigins,
} from "./demo";

export {
  generateDemoRecords,
  generateDemoSupplierProfile,
  createSeededRandom,
  hashSeed,
  listDemoSuppliers,
  resolveDemoPersona,
  DEMO_PERSONA_LABELS,
  DEMO_RECORD_KINDS,
  type DemoPersona,
  type DemoSupplierEntry,
} from "./demoData";

export { MockSupplierAdapter, fetchDemoSupplierProfile } from "./mockAdapter";

export {
  SsRateAccuracyAdapter,
  SS_RATE_ACCURACY_DESCRIPTOR,
  SS_RATE_ACCURACY_SOURCE,
  SS_DEFAULT_UTC_OFFSET,
  unwrapSsEnvelope,
  flattenRateAccuracyRows,
  normalizeSsTimestamp,
  deriveSsIssueSide,
  deriveSsErrorCode,
  deriveSsErrorLabel,
  buildUniqueRefNo,
  resolveSsSupplierId,
  toSsNormalizedInput,
  type SsAdapterOptions,
} from "./ssAdapter";

export {
  SsErrorSessionAdapter,
  SS_ERROR_SESSION_DESCRIPTOR,
  SS_ERROR_SESSION_SOURCE,
  SS_DEFAULT_PAGE_SIZE,
  SS_TARGET_SAMPLE_ROWS,
  SS_MAX_PAGES_PER_STRATUM,
  SS_MAX_STRATA,
  SS_MAX_CONCURRENCY,
  buildStrataPlans,
  mapWithConcurrency,
  pickSpreadPages,
  toErrorSessionInput,
  type SsErrorSessionAdapterOptions,
} from "./ssErrorSessionAdapter";

export {
  SqlRateAccuracyAdapter,
  SQL_RATE_ACCURACY_DESCRIPTOR,
  SQL_RATE_ACCURACY_SOURCE,
  SQL_TEMPLATE_OVERVIEW,
  SQL_TEMPLATE_HOURLY,
  SQL_MAX_SHARD_DAYS,
  SQL_MAX_CONCURRENCY,
  buildShardRanges,
  parseRateAccuracyRows,
  type SqlRateAccuracyAdapterOptions,
} from "./sqlRateAccuracyAdapter";

export {
  parseMarkdownTable,
  readNumericCell,
  readDateTimeCell,
  readDateCell,
  type MarkdownTable,
} from "./markdownTable";

export {
  fetchSsSupplierProfile,
  toFallbackSupplierProfile,
  readSsSupplierName,
  SS_SUPPLIER_DOCUMENT_DESCRIPTOR,
  SS_SUPPLIER_DOCUMENT_SOURCE,
  type FetchSsSupplierProfileOptions,
} from "./ssSupplierDocument";

export {
  normalizeRecord,
  normalizeRecords,
  normalizeDate,
  groupByKind,
  detectConflicts,
  getByPath,
  toNumber,
} from "./normalize";

export {
  ALL_FIELD_MAPPINGS,
  findFieldMapping,
  SS_FIELD_MAPPINGS,
  SS_ERROR_SESSION_FIELD_MAPPINGS,
  SQL_RATE_ACCURACY_FIELD_MAPPINGS,
  SS_ISSUE_CODE_MAP,
  SS_ISSUE_TYPE_STAGE_MAP,
} from "./fieldMappings";
