import type {
  MetricDefinition,
  MetricDomain,
  MetricGroup,
  MetricId,
} from "@/types";
import { METRIC_SCHEMA_VERSION } from "@/constants/app";

/**
 * 指标口径注册表（单一事实来源）。
 *
 * 业务域：酒店分销供应商全链路（查价 → 有效有房返回 → 验价 → 验价通过 → 下单 → 下单成功）。
 *
 * 规范（SPEC.md）：
 * 1. 任何 MetricValue 的 `definition` 字段必须取自本表，不得在调用处临时拼装；
 * 2. 口径变更 = 修改本表 + 递增 `version` + 更新 METRIC_SCHEMA_VERSION；
 * 3. 新增指标必须先在 `MetricId` 联合类型登记，再在此补口径，
 *    否则 `Record<MetricId, MetricDefinition>` 的类型检查会失败；
 * 4. 仅用于诊断的结构性口径（量级、归属占比）必须显式 `scored: false`，
 *    避免"量大"或"归因结构"被误当成供应商好坏计分。
 */

const QWEN_HOTEL_SEARCH = "mcp:qwen/hotel_search.query";
const QWEN_HOTEL_ORDER = "mcp:qwen/hotel_order.query";
const BACKEND_DISTRIBUTION = "api:backend/distribution";
// 2026.11.2 起，不准/归属类指标的首选源切换为 ss_tool；
// 后端 failure_attribution 接线时再恢复登记（源常量随首个使用者一起添加）。
/**
 * ss_tool 真实源：验价不准事件明细。
 * 2026.11.3 起改用平铺明细工具 GetErrorSession（见下方 SS_SOURCE_CAVEAT），
 * 原聚合树工具 GetRateAccuracyStatisticsAsync 保留适配器但不作为首选源。
 */
const SS_RATE_ACCURACY = "mcp:ss_tool/GetErrorSession";

/**
 * sql_query 真实源：SelectDB rateaccuracy 准确率模板。
 * 2026.11.4 起接入（第二阶段），提供请求分母与准确/不准计数，
 * 是 `search_request_count` / `search_accuracy_rate` 的权威源。
 */
const SQL_RATE_ACCURACY = "mcp:sql_query/template_rate_accuracy";

/**
 * 未接线源占位：查价缓存命中监控表。
 * 2026-11 实测该表在探查窗口内无数据，接线前指标保持 no_data 呈现。
 */
const SQL_CACHE_MONITOR = "mcp:sql_query/dws_hotel_monitor_search_csh_r_i";

/**
 * ss_tool 源的通用口径限制说明。
 * 该源只有"不准事件"，没有请求分母与耗时字段；
 * 请求分母自 2026.11.4 起由 sql_query 准确率模板提供（见 SQL_RATE_ACCURACY），
 * 耗时与下单相关指标仍未接通，保持 no_data 安全降级（null，不用 0 兜底）。
 */
const SS_SOURCE_CAVEAT =
  "ss_tool 源仅提供验价不准事件明细，无请求分母与耗时字段；请求分母与准确率绝对值由 sql_query 准确率模板提供，本源支撑的指标以不准事件的原因分类与归属结构为限";

/**
 * sql_query 准确率模板源的口径限制说明（2026-11 实测结论）。
 *
 * 三个必须写进口径、否则读者会误读的源特性：
 * 1. 统计对象是**验价回源样本**（rateaccuracy 表），不是全部前端查价请求；
 * 2. 网关按 Markdown 表格返回，且在 200 行处**静默截断**，
 *    故趋势按 ≤7 天分片，并用「Σ分片 == 整窗口汇总」交叉校验，不一致即降级告警；
 * 3. 供应商准确率直接采用源侧判定口径（准确数 / 总请求数），聚合层按分片做等价求和，
 *    不重新判定准确性、不做二次加工。
 */
const SQL_RATE_ACCURACY_CAVEAT =
  "统计对象为验价回源样本（rateaccuracy 明细表），不含未回源的本地缓存命中；源侧按小时聚合，网关在 200 行处静默截断，故趋势按 ≤7 天分片拉取并以整窗口汇总交叉校验，不一致时降级并告警";

/**
 * 分层抽样口径说明（2026.11.3 起适用）。
 * 源数据量远超可拉取上限（单日约 2.2 万行、30 日约 52 万行），
 * 因此按趋势桶分层、桶内均匀取页，并用「桶权威总数 / 桶取回行数」加权。
 * 结果：量级与趋势序列是**精确值**，错误分类占比是时间均匀覆盖下的**无偏估计**。
 */
const SS_SAMPLING_CAVEAT =
  "本源按趋势桶分层抽样：每层单独读取权威事件总数并按「总数 / 取回行数」加权，故事件量级与分时段趋势为精确值，错误分类占比为时间均匀覆盖下的无偏估计（非全量逐行核对）";

/**
 * 归属口径说明（2026.11 实测结论，必须显式告知读者）。
 * `IssueData` 入参不构成供应商侧/渠道侧的互斥划分（带关键词过滤时
 * true/false/缺省的 total 完全相同，无过滤时 true 是 false 的子集而非补集），
 * 且抽样 90 个 session 的 issueSide 全部为 Supplier。
 */
const SS_ATTRIBUTION_CAVEAT =
  "归属口径受限：源字段无法互斥划分供应商侧/渠道侧（IssueData 入参经实测不构成划分），抽样核验的会话 issueSide 均为供应商侧，故本源事件一律标记为供应商侧、待排查占比结构性为 0%；这不代表已完成人工归因，跨方定责须以双方联合排查记录为准";

/** 各域中文名与综合健康度权重（权重之和必须为 1） */
const DOMAIN_META: Record<MetricDomain, { label: string; weight: number }> = {
  quality: { label: "报价质量", weight: 0.3 },
  conversion: { label: "链路转化", weight: 0.3 },
  performance: { label: "响应性能", weight: 0.2 },
  service: { label: "失败归属", weight: 0.1 },
  risk: { label: "待排查风险", weight: 0.1 },
};

export const DOMAIN_LABELS: Record<MetricDomain, string> = Object.fromEntries(
  (Object.keys(DOMAIN_META) as MetricDomain[]).map((d) => [
    d,
    DOMAIN_META[d].label,
  ]),
) as Record<MetricDomain, string>;

export const DOMAIN_WEIGHTS: Record<MetricDomain, number> = Object.fromEntries(
  (Object.keys(DOMAIN_META) as MetricDomain[]).map((d) => [
    d,
    DOMAIN_META[d].weight,
  ]),
) as Record<MetricDomain, number>;

/**
 * 展示分组元信息（仅看板 / 报告的分层组织用）。
 *
 * `displayWeight` 是展示文案里的 80/20 叙事权重，
 * **不得被 utils/scoring 引用**：综合健康度仍按 DOMAIN_WEIGHTS 五维计算。
 */
export const GROUP_META: Record<
  MetricGroup,
  {
    label: string;
    displayWeight: number;
    /** 展示权重文案，渲染层直接引用，避免组件内做乘法换算 */
    displayWeightLabel: string;
    hint: string;
  }
> = {
  technical: {
    label: "技术指标",
    displayWeight: 0.8,
    displayWeightLabel: "80%",
    hint: "展示权重 80% · 准确率 / 失败率 / 缓存命中 / 耗时",
  },
  business: {
    label: "业务表现",
    displayWeight: 0.2,
    displayWeightLabel: "20%",
    hint: "展示权重 20% · TTV / 订单数 / LOS / Lead Time",
  },
};

/**
 * 指标 → 展示分组。编译期穷举：新增 MetricId 漏分组会直接报错。
 *
 * 归类逻辑：凡是描述"供应商接口本身好坏"的（准确 / 失败 / 缓存 / 耗时 / 归属）
 * 进技术组；描述"这门生意做得多大"的（成交额 / 单量 / 客单结构 / 转化）进业务组。
 */
export const METRIC_GROUPS: Record<MetricId, MetricGroup> = {
  // 技术指标
  search_request_count: "technical",
  search_accuracy_rate: "technical",
  search_fail_rate: "technical",
  inaccuracy_event_count: "technical",
  valid_availability_rate: "technical",
  price_verify_match_rate: "technical",
  cache_hit_rate: "technical",
  p95_response_ms: "technical",
  supplier_side_fail_share: "technical",
  pending_investigation_share: "technical",
  // 业务表现
  ttv_total_amount: "business",
  order_count: "business",
  los_avg_nights: "business",
  leadtime_avg_days: "business",
  order_request_rate: "business",
  order_success_rate: "business",
  end_to_end_conversion_rate: "business",
};

export const METRIC_DEFINITIONS: Record<MetricId, MetricDefinition> = {
  search_accuracy_rate: {
    name: "供应商准确率",
    code: "search_accuracy_rate",
    domain: "quality",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "查价与验价一致的验价回源请求数 / 验价回源请求总数 × 100%",
    numerator:
      "查价与验价结果一致（判定为准确，源侧 issue_id=0）的验价回源请求数",
    denominator:
      "统计窗口内全部验价回源请求数（rateaccuracy 明细表按 SupplierID 聚合）",
    scope:
      "按回源请求发生日期归属（Asia/Shanghai 墙上时间）；同一次会话多次回源按次计数；以供应商 SupplierID 聚合；口径定义：查价与验价一致即为准确，不一致即为不准",
    exclusions: [
      "我方缓存未过期导致的本地命中（未真正回源供应商）",
      "参数非法被前置校验拦截的请求",
    ],
    source: SQL_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      SQL_RATE_ACCURACY_CAVEAT,
      "供应商准确率直接采用 sql 源给出的判定口径（准确数 / 总请求数），聚合层仅按分片做等价求和，不重新判定、不做二次加工",
      "价格波动型不一致（供应商临时调价）与真报价错误在源系统中共用标记，报告需注明",
    ],
    thresholds: { healthy: 98, watch: 95, risk: 90, minSample: 20 },
  },
  search_fail_rate: {
    name: "查价失败率",
    code: "search_fail_rate",
    domain: "quality",
    kind: "percent",
    direction: "lower_is_better",
    unit: "%",
    formula: "查价与验价不一致的验价回源请求数 / 验价回源请求总数 × 100%",
    numerator:
      "查价与验价结果不一致（判定为不准，源侧非 accurate 标记）的请求数",
    denominator: "统计窗口内全部验价回源请求数（与供应商准确率同源同分母）",
    scope:
      "按回源请求发生日期归属（Asia/Shanghai 墙上时间）；与供应商准确率互补，两者之和恒为 100%（含舍入差）",
    exclusions: ["1001/1002 等视为准确的判定归入准确侧，不计入本指标分子"],
    source: SQL_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      SQL_RATE_ACCURACY_CAVEAT,
      "本指标是供应商准确率的互补展示位，同一份计数算出，不重复扣分，不参与综合健康度打分",
    ],
    thresholds: { healthy: 2, watch: 5, risk: 10, minSample: 20 },
    // 与 search_accuracy_rate 完全互补，计分入会重复惩罚同一个缺口
    scored: false,
  },
  inaccuracy_event_count: {
    name: "报价不准事件数",
    code: "inaccuracy_event_count",
    domain: "quality",
    kind: "count",
    direction: "lower_is_better",
    unit: "次",
    formula: "COUNT(被判定为报价不准或验价拦截的失败/不准事件)",
    scope:
      "按事件登记日期归属；含查价与验价两个阶段的不准事件，一次请求可对应多条分类",
    exclusions: ["已判定为我方侧原因的重复上报事件（合并至主事件）"],
    source: SS_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      SS_SOURCE_CAVEAT,
      SS_SAMPLING_CAVEAT,
      "事件数按记录权重求和（权重 = 分层权威总数 / 该层取回行数），不直接数记录条数",
      "同一 sessionId 可对应多条不同房型/RatePlan 的不准事件，事件数 ≥ 会话数",
    ],
    thresholds: { healthy: 0, watch: 5, risk: 20 },
    // 量级型诊断指标：事件多少受流量规模影响，不代表供应商质量水平
    scored: false,
  },

  search_request_count: {
    name: "查价请求量",
    code: "search_request_count",
    domain: "conversion",
    kind: "count",
    direction: "higher_is_better",
    unit: "次",
    formula: "COUNT(回源该供应商的验价请求)",
    scope:
      "按回源请求发生日期归属（Asia/Shanghai 墙上时间）；以 rateaccuracy 明细表计数，聚合桶按权重求和",
    exclusions: ["被限流或熔断未真正发出的请求"],
    source: SQL_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      SQL_RATE_ACCURACY_CAVEAT,
      "量级指标：只反映接入规模与流量分配，不代表供应商服务质量好坏，不参与综合健康度打分",
    ],
    scored: false,
  },
  valid_availability_rate: {
    name: "有效有房率",
    code: "valid_availability_rate",
    domain: "conversion",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "返回有效有房的查价数 / 查价返回总数 × 100%",
    numerator: "查价返回状态为有房、且价格与库存字段完整的返回数",
    denominator: "统计窗口内全部查价返回数",
    scope: "按查价请求发起日期归属；有房判定以供应商返回的库存字段为准",
    exclusions: ["返回成功但价格字段缺失、无法参与后续验价的记录"],
    source: QWEN_HOTEL_SEARCH,
    version: METRIC_SCHEMA_VERSION,
    thresholds: { healthy: 75, watch: 60, risk: 45, minSample: 20 },
  },
  price_verify_match_rate: {
    name: "验价一致率",
    code: "price_verify_match_rate",
    domain: "conversion",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "验价通过数 / 验价请求数 × 100%",
    numerator:
      "验价返回价格与查价报价一致（在允许浮动区间内）且库存仍可订的次数",
    denominator: "统计窗口内全部验价请求次数",
    scope: "按验价请求发起日期归属；允许浮动区间以分销协议约定为准",
    exclusions: ["用户主动取消、未收到验价响应的超时请求（单列于失败分布）"],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    caveats: ["验价拦截偏高会直接压低下单转化，是双方复盘的第一优先排查项"],
    thresholds: { healthy: 97, watch: 93, risk: 85, minSample: 10 },
  },
  order_request_rate: {
    name: "下单请求率",
    code: "order_request_rate",
    domain: "conversion",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "下单请求数 / 验价通过数 × 100%",
    numerator: "验价通过后实际提交到供应商的下单请求数",
    denominator: "统计窗口内验价通过的次数",
    scope: "按下单请求发起日期归属；以分销侧订单流水为口径",
    exclusions: ["用户填写信息未完成而主动放弃的会话"],
    source: BACKEND_DISTRIBUTION,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "该环节受我方前端流量、用户意愿与页面转化影响，不完全由供应商决定，不参与综合健康度打分",
    ],
    scored: false,
    thresholds: { healthy: 85, watch: 70, risk: 50, minSample: 10 },
  },
  order_success_rate: {
    name: "下单成功率",
    code: "order_success_rate",
    domain: "conversion",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "下单成功数 / 下单请求数 × 100%",
    numerator: "供应商确认出单、返回有效订单号的下单请求数",
    denominator: "统计窗口内全部下单请求数",
    scope: "按下单请求发起日期归属；异步确认单以首次确认结果为准",
    exclusions: ["我方侧支付失败导致的下单未提交（不计入分母）"],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    thresholds: { healthy: 98, watch: 95, risk: 90, minSample: 5 },
  },
  end_to_end_conversion_rate: {
    name: "端到端转化率",
    code: "end_to_end_conversion_rate",
    domain: "conversion",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "下单成功数 / 查价请求数 × 100%",
    numerator: "统计窗口内该供应商的下单成功数",
    denominator: "统计窗口内该供应商的查价请求数",
    scope: "按查价请求发起日期归属；跨日链路以首环节日期为准",
    exclusions: ["压测流量、内部拨测流量"],
    source: BACKEND_DISTRIBUTION,
    version: METRIC_SCHEMA_VERSION,
    thresholds: { healthy: 5, watch: 2.5, risk: 1, minSample: 20 },
  },

  // ---------- 业务表现（订单域，数据源未接线，no_data 占位） ----------
  ttv_total_amount: {
    name: "TTV 总成交额",
    code: "ttv_total_amount",
    domain: "conversion",
    kind: "currency_cny",
    direction: "higher_is_better",
    unit: "元",
    formula:
      "双确认订单金额之和：渠道订单状态与供应商订单状态均为「确认」的订单成交额累计",
    numerator: "双确认口径下的订单成交金额（含税口径以分销协议为准）",
    denominator: "无（量级型指标，非比率）",
    scope:
      "按订单确认日期归属；TTV 是一组指标，任意数值由「统计周期 × 币种 × 口径版本」三要素共同确定，本工具默认双确认口径",
    exclusions: [
      "任一方未确认或后续取消/no-show 的订单",
      "非 CNY 币种订单（未折算，暂不纳入）",
    ],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "数据源未接线：qwen 订单 MCP 仍为对接位，接线前本指标以无数据（—）呈现，不用 0 或估算兜底",
      "币种暂定 CNY，多币种未折算，跨供应商对比时需确认订单币种结构",
      "规模型业务指标：反映合作体量而非供应商接口质量，不参与综合健康度打分",
    ],
    scored: false,
  },
  order_count: {
    name: "订单数",
    code: "order_count",
    domain: "conversion",
    kind: "count",
    direction: "higher_is_better",
    unit: "单",
    formula: "COUNT(渠道侧与供应商侧均确认为「确认」的订单)",
    scope: "按订单确认日期归属；双确认口径与 TTV 一致",
    exclusions: ["任一方未确认或已取消订单", "测试单/人工拨测单"],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "数据源未接线：qwen 订单 MCP 仍为对接位，接线前以无数据（—）呈现",
      "量级指标：受流量分配与前端转化影响，不代表供应商接口质量，不参与综合健康度打分",
    ],
    scored: false,
  },
  los_avg_nights: {
    name: "LOS 平均入住天数",
    code: "los_avg_nights",
    domain: "conversion",
    kind: "duration_days",
    direction: "higher_is_better",
    unit: "天",
    formula: "Σ(离店日期 − 入住日期) / 双确认订单数",
    scope: "按订单确认日期归属；口径为夜数（离店 − 入住），仅统计双确认订单",
    exclusions: ["钟点房/日租等非夜数口径产品", "未确认或已取消订单"],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "数据源未接线：qwen 订单 MCP 仍为对接位，接线前以无数据（—）呈现",
      "反映客单结构而非供应商质量，不参与综合健康度打分",
    ],
    scored: false,
  },
  leadtime_avg_days: {
    name: "Lead Time 平均预订提前期",
    code: "leadtime_avg_days",
    domain: "conversion",
    kind: "duration_days",
    direction: "higher_is_better",
    unit: "天",
    formula: "Σ(入住日期 − 预订日期) / 双确认订单数",
    scope: "按订单确认日期归属；预订日期取渠道侧下单时间（Asia/Shanghai）",
    exclusions: ["未确认或已取消订单", "长住/包房等非分销常规单"],
    source: QWEN_HOTEL_ORDER,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "数据源未接线：qwen 订单 MCP 仍为对接位，接线前以无数据（—）呈现",
      "预订提前期受客源结构与渠道特性影响，非供应商可控项，不参与综合健康度打分",
    ],
    scored: false,
  },

  p95_response_ms: {
    name: "P95 响应耗时",
    code: "p95_response_ms",
    domain: "performance",
    kind: "duration_ms",
    direction: "lower_is_better",
    unit: "ms",
    formula: "PERCENTILE(查价响应耗时, 0.95)，最近秩法",
    numerator: "按耗时升序排列后第 ⌈0.95 × N⌉ 个样本的耗时",
    denominator: "统计窗口内全部有效查价响应样本数 N",
    scope:
      "按请求发起日期归属；耗时为我方发出请求到收到供应商完整响应的墙钟时间",
    exclusions: ["我方侧超时后未收到响应的请求（单列于失败分布）"],
    source: QWEN_HOTEL_SEARCH,
    version: METRIC_SCHEMA_VERSION,
    caveats: ["采用最近秩法而非插值法，样本量较小时分位数会有跳变"],
    thresholds: { healthy: 800, watch: 1500, risk: 3000, minSample: 10 },
  },
  cache_hit_rate: {
    name: "缓存命中率",
    code: "cache_hit_rate",
    domain: "performance",
    kind: "percent",
    direction: "higher_is_better",
    unit: "%",
    formula: "命中本地缓存未回源的查价数 / 查价请求总数 × 100%",
    numerator: "查价请求中由未过期缓存直接返回、未真正回源供应商的次数",
    denominator: "统计窗口内该供应商全部查价请求数（含回源与缓存命中）",
    scope:
      "按查价请求发起日期归属；与验价回源准确率互补（本指标分母含未回源部分）",
    exclusions: ["参数非法被前置校验拦截的请求"],
    source: SQL_CACHE_MONITOR,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "数据源未接线：dws_hotel_monitor_search_csh_r_i 实测探查窗口内无数据，接线前本指标以无数据（—）呈现，不用 0 或估算兜底",
      "阈值为暂定口径，接线后需按真实分布与业务确认后再调整",
      "命中率高矮同时受我方缓存策略与供应商价格稳定性影响，不单独作为供应商好坏结论，不参与综合健康度打分",
    ],
    thresholds: { healthy: 60, watch: 40, risk: 25, minSample: 20 },
    scored: false,
  },

  supplier_side_fail_share: {
    name: "供应商侧失败占比",
    code: "supplier_side_fail_share",
    domain: "service",
    kind: "percent",
    direction: "lower_is_better",
    unit: "%",
    formula: "归属为供应商侧的失败/不准事件数 / 全部失败与不准事件数 × 100%",
    numerator: "归因判定为供应商侧（报价错误、库存不实、出单失败等）的事件数",
    denominator: "统计窗口内全部失败与不准事件数（含我方侧与待排查）",
    scope: "按事件登记日期归属；归因结论以双方联合排查记录为准",
    exclusions: ["尚未开始归因的新增事件（计入待排查，不计入本指标分子）"],
    source: SS_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "结构性口径：用于双方协同定位责任分布，不代表供应商绝对质量水平，不参与综合健康度打分",
      SS_ATTRIBUTION_CAVEAT,
      SS_SOURCE_CAVEAT,
    ],
    scored: false,
    thresholds: { healthy: 40, watch: 60, risk: 80, minSample: 5 },
  },

  pending_investigation_share: {
    name: "待排查事件占比",
    code: "pending_investigation_share",
    domain: "risk",
    kind: "percent",
    direction: "lower_is_better",
    unit: "%",
    formula: "归因为待排查的失败/不准事件数 / 全部失败与不准事件数 × 100%",
    numerator: "归因状态为待排查（未完成联合定位）的事件数",
    denominator: "统计窗口内全部失败与不准事件数",
    scope: "按事件登记日期归属；快照口径，取窗口结束时的归因状态",
    exclusions: ["已明确判定为我方侧或供应商侧的事件"],
    source: SS_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "该指标反映的是我方归因与排查能力，占比高会直接削弱报告结论可信度，不参与综合健康度打分",
      SS_ATTRIBUTION_CAVEAT,
      "受归属口径限制，接入 ss_tool 明细源后本指标结构性为 0%，不代表已完成人工归因",
    ],
    scored: false,
    thresholds: { healthy: 5, watch: 15, risk: 30, minSample: 5 },
  },
};

/** 派生指标口径：本身不来自数据源，由 utils 计算产生 */
export const DERIVED_DEFINITIONS = {
  funnel: {
    name: "全链路转化漏斗",
    code: "distribution_conversion_funnel",
    domain: "conversion",
    kind: "count",
    direction: "higher_is_better",
    unit: "次",
    formula:
      "各环节请求数逐级转化：查价请求 → 有效有房返回 → 验价请求 → 验价通过 → 下单请求 → 下单成功",
    scope: "以会话为链路单位；各环节按请求发起日期归属，跨日链路归入首环节日期",
    exclusions: ["压测流量、内部拨测流量"],
    source: BACKEND_DISTRIBUTION,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "漏斗各环节计数单调不增；若出现后环节大于前环节，说明存在跨源口径错配，需优先排查",
    ],
  },
  healthScore: {
    name: "供应商综合健康度",
    code: "supplier_health_score",
    domain: "risk",
    kind: "score",
    direction: "higher_is_better",
    unit: "分",
    formula:
      "Σ(维度得分 × 维度权重)；维度得分 = 该域各计分指标归一化得分的算术平均",
    scope:
      "按统计窗口内各指标结果计算；无数据指标不计入分母（避免拉低/抬高得分）",
    exclusions: [
      "status 为 no_data 的指标",
      "definition.scored 为 false 的诊断型指标（量级与归属结构性口径）",
    ],
    source: "computed:utils/scoring",
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "诊断型指标照常展示并写入报告，但不计入总分",
      "部分维度未接入数据时，总分只对已接入维度重新归一化权重，并附 coverage（维度覆盖率与置信度）说明；该分数不等于全维度体检结论，低置信时不得单独作为对外评级依据",
      "权重与阈值为内部管理口径，对外复盘时需一并说明",
      "综合得分不可跨口径版本比较",
    ],
  },
  errorDistribution: {
    name: "失败与不准原因分布",
    code: "failure_reason_distribution",
    domain: "quality",
    kind: "count",
    direction: "lower_is_better",
    unit: "次",
    formula:
      "按 阶段 + 错误分类 分组 COUNT，占比 = 分组次数 / 总次数；累计占比用于帕累托",
    scope:
      "按事件登记日期归属；一次请求可命中多个分类（不去重）；每行附带归属方与影响会话数",
    exclusions: ["分类为“其他/待定”的记录单列，不并入主因"],
    source: SS_RATE_ACCURACY,
    version: METRIC_SCHEMA_VERSION,
    caveats: [
      "ss_tool 叶子行不携带 IssueID，错误编码由不准原因文本按字典（am_channel_issue_dict）关键词推导，决策链：锁房 → 超时 → 价格/取消/餐型位掩码 → 无房细分 → 其他",
      SS_SAMPLING_CAVEAT,
      SS_ATTRIBUTION_CAVEAT,
    ],
  },
} as const satisfies Record<string, MetricDefinition>;

export type DerivedMetricKey = keyof typeof DERIVED_DEFINITIONS;

/** 取指标口径；未登记会直接抛错，避免静默产出口径不明的数字 */
export function getMetricDefinition(id: MetricId): MetricDefinition {
  const definition = METRIC_DEFINITIONS[id];
  if (!definition) {
    throw new Error(`[metricDefinitions] 未登记的指标口径: ${id}`);
  }
  return definition;
}

/** 取派生指标口径 */
export function getDerivedDefinition(key: DerivedMetricKey): MetricDefinition {
  return DERIVED_DEFINITIONS[key];
}

/** 按域筛选指标 ID */
export function getMetricIdsByDomain(domain: MetricDomain): MetricId[] {
  return (Object.keys(METRIC_DEFINITIONS) as MetricId[]).filter(
    (id) => METRIC_DEFINITIONS[id].domain === domain,
  );
}

/**
 * 是否为计分指标。
 * 口径中显式 `scored: false` 的诊断型指标不参与健康度打分与 topIssues。
 */
export function isScoredMetric(id: MetricId): boolean {
  return METRIC_DEFINITIONS[id]?.scored !== false;
}

/** 全部指标 ID（按域内声明顺序） */
export const ALL_METRIC_IDS = Object.keys(METRIC_DEFINITIONS) as MetricId[];
