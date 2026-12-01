// 指标字典：五维模型。技术指标占权 90%，业务体量仅作 10% 背景参考。
// 每个指标含：口径、公式、方向、阈值(target/warn/fail)、维度内权重、常见根因、未来 MCP 字段映射。

export const DIMENSIONS = [
  { id: 'A', name: '价格与有价资源质量', short: '价格与有价', weight: 0.3, color: '#0f766e' },
  { id: 'B', name: '缓存与查询效率', short: '缓存与效率', weight: 0.2, color: '#1d4ed8' },
  { id: 'C', name: '交易下单链路', short: '交易下单', weight: 0.25, color: '#b45309' },
  { id: 'D', name: '接口稳定性与内容映射', short: '稳定性与映射', weight: 0.15, color: '#7c3aed' },
  { id: 'E', name: '业务表现（体量参考）', short: '业务体量', weight: 0.1, color: '#64748b' },
];

const M = (o) => o;

export const METRICS = [
  // ---------- A 价格与有价资源质量 ----------
  M({
    key: 'priceAccuracyRate', name: '查验价准确率', dim: 'A', unit: '%', direction: 'up',
    target: 0.96, warn: 0.92, fail: 0.85, weight: 0.22, redline: 0.85,
    formula: '验价返回价与报价一致的请求数 ÷ 验价请求总数',
    source: '直连网关验价日志 × 交易中台报价快照',
    mcpField: 'price_check.consistency_rate',
    causes: ['供应商价格源实时抖动', '我方缓存 TTL 过宽导致报价陈旧', '节假日/促销价未同步', '房型维度价格映射串档'],
  }),
  M({
    key: 'pricedRoomRate', name: '资源有价率（房型级）', dim: 'A', unit: '%', direction: 'up',
    target: 0.93, warn: 0.85, fail: 0.75, weight: 0.16,
    formula: '窗口内至少返回过一次有效报价的房型数 ÷ 在线可售房型数',
    source: '询价响应日志 × 静态房型库', mcpField: 'avail.room_priced_rate',
    causes: ['库存增量同步延迟或中断', '房型映射失效/重复', '供应商侧主动关房', '价格计划未覆盖分销渠道'],
  }),
  M({
    key: 't30PricedRate', name: 'T+30 日期有价率', dim: 'A', unit: '%', direction: 'up',
    target: 0.8, warn: 0.7, fail: 0.58, weight: 0.1,
    formula: '入住日在 T+1~T+30 区间内返回有效报价的「酒店×日期」组合占比',
    source: '长周期询价扫描任务', mcpField: 'avail.long_horizon_priced_rate',
    causes: ['供应商远期价格未开价（仅开放短周期）', '价格计划有效期过短', '满房率统计口径异常'],
  }),
  M({
    key: 'lastMinutePricedRate', name: '当日入住有价率', dim: 'A', unit: '%', direction: 'up',
    target: 0.55, warn: 0.45, fail: 0.35, weight: 0.08,
    formula: '入住日=当天的请求中返回有效可售价的占比', source: '实时询价日志',
    mcpField: 'avail.last_minute_priced_rate',
    causes: ['当日房态推送延迟', '供应商 Last-minute 策略关闭', '缓存强制走陈旧价被过滤'],
  }),
  M({
    key: 'noPriceReturnRate', name: '无价返回率', dim: 'A', unit: '%', direction: 'down',
    target: 0.04, warn: 0.08, fail: 0.15, weight: 0.1,
    formula: '返回空价格列表的询价请求 ÷ 有效询价请求', source: '直连网关响应码',
    mcpField: 'price.no_price_rate',
    causes: ['请求参数（人数/床型）不被支持', '供应商侧价格计划过滤', '渠道映射码错误'],
  }),
  M({
    key: 'closeOutRate', name: '满房率 close-out', dim: 'A', unit: '%', direction: 'down',
    target: 0.06, warn: 0.12, fail: 0.2, weight: 0.07,
    formula: '返回"无可售库存"的请求占比', source: '库存响应标记',
    mcpField: 'avail.closeout_rate',
    causes: ['真实售罄集中（旺季/展会）', '库存同步滞后导致假性满房', '房型库存未拆分'],
  }),
  M({
    key: 'priceSpreadOver3', name: '超额价差率（>3%）', dim: 'A', unit: '%', direction: 'down',
    target: 0.02, warn: 0.05, fail: 0.1, weight: 0.09,
    formula: '验价偏差绝对值 >3% 的请求 ÷ 验价请求', source: '验价明细表',
    mcpField: 'price_check.spread_over_3pct_rate',
    causes: ['缓存价格陈旧', '供应商调价频繁', '税费/促销拆分口径不一致'],
  }),
  M({
    key: 'rateParityGap', name: '渠道价差率', dim: 'A', unit: '%', direction: 'down',
    target: 0.02, warn: 0.05, fail: 0.09, weight: 0.08,
    formula: '同酒店同日期下，本供应商价与其他渠道最优价的平均正向价差', source: '比价抓取任务',
    mcpField: 'price.rate_parity_gap',
    causes: ['供应商给分销渠道的价格劣于直连', '未拿到最优价格计划', '佣金/含税口径差异'],
  }),
  M({
    key: 'priceChangeFreq', name: '价格变动频次', dim: 'A', unit: 'count', direction: 'down',
    target: 3, warn: 8, fail: 15, weight: 0.05, digits: 1,
    formula: '同一房型同一入住日的挂牌价日均变更次数', source: '价格变更流水',
    mcpField: 'price.change_freq_per_day',
    causes: ['供应商收益管理系统频繁调价', '多价格计划轮播覆盖', '推送重复触发'],
  }),
  M({
    key: 'lowestPriceSellRate', name: '最低价可售率', dim: 'A', unit: '%', direction: 'up',
    target: 0.75, warn: 0.65, fail: 0.5, weight: 0.05,
    formula: '有报价酒店中，报价≤平台同酒店全网最低价的酒店占比', source: '比价抓取任务',
    mcpField: 'price.lowest_sellable_rate',
    causes: ['价格优势资源不足', '供应商分层控价', '房型维度未覆盖低价计划'],
  }),

  // ---------- B 缓存与查询效率 ----------
  M({
    key: 'cacheHitRate', name: '缓存命中率', dim: 'B', unit: '%', direction: 'up',
    target: 0.78, warn: 0.65, fail: 0.5, weight: 0.18,
    formula: '命中价格/库存缓存的询价请求 ÷ 询价请求总数（搜索、验价分开统计，此处为综合）',
    source: '缓存服务访问日志', mcpField: 'cache.hit_rate',
    causes: ['TTL 设置过短', '缓存键粒度过细（含人数/床型导致碎片）', '长尾酒店未预热', '命中率过高反而意味着价格陈旧'],
  }),
  M({
    key: 'cacheStaleRate', name: '缓存污染率', dim: 'B', unit: '%', direction: 'down',
    target: 0.02, warn: 0.06, fail: 0.12, weight: 0.2,
    formula: '命中缓存但验价时价格/库存已失效的请求 ÷ 命中缓存请求', source: '缓存服务 × 验价明细',
    mcpField: 'cache.stale_hit_rate',
    causes: ['TTL 未按日期临近度分层', '供应商价格变更未触发主动失效', '满房标记未同步刷新'],
  }),
  M({
    key: 'cacheAgeAvg', name: '平均缓存年龄', dim: 'B', unit: 'min', direction: 'down',
    target: 5, warn: 15, fail: 30, weight: 0.12, digits: 1,
    formula: '命中请求所用缓存的写入时间距当前秒数的均值', source: '缓存元数据',
    mcpField: 'cache.avg_age_minutes',
    causes: ['TTL 全局统一未按热销分层', '预热任务周期过长'],
  }),
  M({
    key: 'originFetchRate', name: '回源率', dim: 'B', unit: '%', direction: 'down',
    target: 0.22, warn: 0.35, fail: 0.5, weight: 0.1,
    formula: '穿透缓存直接请求供应商接口的次数 ÷ 询价请求', source: '网关回源标记',
    mcpField: 'cache.origin_fetch_rate',
    causes: ['冷启动/长尾请求占比高', '缓存键碎片化', '主动失效风暴'],
  }),
  M({
    key: 'queryP95', name: '询价 P95 耗时', dim: 'B', unit: 'ms', direction: 'down',
    target: 450, warn: 900, fail: 1600, weight: 0.15,
    formula: '询价接口响应时间 P95 分位', source: '网关 APM', mcpField: 'latency.query_p95_ms',
    causes: ['供应商接口慢', '回源比例上升', '多日期批量询价串行'],
  }),
  M({
    key: 'queryP99', name: '询价 P99 耗时', dim: 'B', unit: 'ms', direction: 'down',
    target: 900, warn: 1800, fail: 3000, weight: 0.1,
    formula: '询价接口响应时间 P99 分位', source: '网关 APM', mcpField: 'latency.query_p99_ms',
    causes: ['长尾日期查询未截断', '供应商侧偶发阻塞', '超时重试放大'],
  }),
  M({
    key: 'timeoutRate', name: '查询超时率', dim: 'B', unit: '%', direction: 'down',
    target: 0.003, warn: 0.01, fail: 0.03, weight: 0.1, digits: 2,
    formula: '超过网关超时阈值的询价请求 ÷ 询价请求', source: '网关超时日志',
    mcpField: 'latency.timeout_rate',
    causes: ['供应商响应变慢', '超时阈值与供应商 P99 不匹配', '连接池耗尽'],
  }),
  M({
    key: 'slowQueryShare', name: '慢查询占比（>1s）', dim: 'B', unit: '%', direction: 'down',
    target: 0.02, warn: 0.05, fail: 0.12, weight: 0.05,
    formula: '响应时间 >1000ms 的询价请求占比', source: '网关 APM', mcpField: 'latency.slow_share',
    causes: ['多酒店合并询价未拆分', '供应商批量接口性能差'],
  }),

  // ---------- C 交易下单链路 ----------
  M({
    key: 'bookingFailureRate', name: '订单失败率', dim: 'C', unit: '%', direction: 'down',
    target: 0.02, warn: 0.045, fail: 0.08, weight: 0.2, redline: 0.08,
    formula: '下单未成功（含供应商返回失败/超时未落库）÷ 下单请求总数', source: '交易中台订单流水',
    mcpField: 'booking.failure_rate',
    causes: ['库存校验失败（房量已耗尽）', '价格与下单价不一致被拦截', '供应商接口 5xx', '必填字段校验不通过'],
  }),
  M({
    key: 'priceMismatchFailShare', name: '验价不一致致失败占比', dim: 'C', unit: '%', direction: 'down',
    target: 0.05, warn: 0.15, fail: 0.3, weight: 0.12,
    formula: '因价格不一致导致的下单失败数 ÷ 下单失败总数', source: '订单失败原因码',
    mcpField: 'booking.fail_share_price_mismatch',
    causes: ['缓存价格陈旧', '供应商调价未推送', '验价与下单之间时间窗过长'],
  }),
  M({
    key: 'retryableErrorShare', name: '可重试错误占比', dim: 'C', unit: '%', direction: 'down',
    target: 0.15, warn: 0.35, fail: 0.55, weight: 0.08,
    formula: '归类为可重试的失败（超时/5xx/瞬时锁）÷ 下单失败总数', source: '错误码分类表',
    mcpField: 'booking.fail_share_retryable',
    causes: ['供应商接口不稳定', '重试策略过于激进放大流量', '幂等键缺失'],
  }),
  M({
    key: 'confirmRate', name: '确认率', dim: 'C', unit: '%', direction: 'up',
    target: 0.99, warn: 0.97, fail: 0.94, weight: 0.14,
    formula: '最终拿到供应商确认号的订单 ÷ 下单成功订单', source: '订单状态机',
    mcpField: 'booking.confirm_rate',
    causes: ['人工确认流程慢', '供应商异步确认未回调', '超时未确认被自动取消'],
  }),
  M({
    key: 'instantConfirmRate', name: '秒确认率（≤5s）', dim: 'C', unit: '%', direction: 'up',
    target: 0.85, warn: 0.7, fail: 0.55, weight: 0.12,
    formula: '下单后 5 秒内返回确认号的订单 ÷ 下单成功订单', source: '订单状态机时间戳',
    mcpField: 'booking.instant_confirm_rate',
    causes: ['供应商非直连需人工确认', '确认轮询间隔过大', 'CM 中转链路长'],
  }),
  M({
    key: 'avgConfirmMinutes', name: '平均确认时长', dim: 'C', unit: 'min', direction: 'down',
    target: 3, warn: 12, fail: 30, weight: 0.1, digits: 1,
    formula: '下单成功至获得确认号的平均分钟数', source: '订单状态机时间戳',
    mcpField: 'booking.avg_confirm_minutes',
    causes: ['人工确认占比高', '供应商回调延迟', '夜间无人值守时段堆积'],
  }),
  M({
    key: 'sellerRejectRate', name: '拒单率', dim: 'C', unit: '%', direction: 'down',
    target: 0.005, warn: 0.015, fail: 0.035, weight: 0.1, digits: 2,
    formula: '供应商主动拒单的订单 ÷ 下单成功订单', source: '订单状态机',
    mcpField: 'booking.seller_reject_rate',
    causes: ['假性可售（库存/价格未及时关闭）', '超售控制', '价格过低主动取消'],
  }),
  M({
    key: 'shopOutRate', name: '到店无房率 shop-out', dim: 'C', unit: '%', direction: 'down',
    target: 0.0005, warn: 0.0015, fail: 0.003, weight: 0.08, digits: 3, redline: 0.003,
    formula: '客人到店无房的订单 ÷ 已确认订单', source: '客服工单 + 履约标记',
    mcpField: 'ops.shopout_rate',
    causes: ['供应商超售', '房态推送缺失', '入住日期与保留房冲突', '手工单未同步 PMS'],
  }),
  M({
    key: 'cancelRate', name: '取消率', dim: 'C', unit: '%', direction: 'down',
    target: 0.12, warn: 0.18, fail: 0.28, weight: 0.06,
    formula: '用户取消订单 ÷ 已确认订单', source: '订单状态机', mcpField: 'order.cancel_rate',
    causes: ['取消政策劣于竞品', '确认慢导致用户流失', '价格被比价反超'],
  }),

  // ---------- D 接口稳定性与内容映射 ----------
  M({
    key: 'apiSuccessRate', name: 'API 成功率', dim: 'D', unit: '%', direction: 'up',
    target: 0.999, warn: 0.995, fail: 0.985, weight: 0.18, digits: 2,
    formula: '四类接口（查询/验价/下单/取消）业务成功响应占比（加权按调用量）',
    source: '网关调用日志', mcpField: 'api.success_rate',
    causes: ['供应商侧发布异常', '字段校验失败', '鉴权 token 过期'],
  }),
  M({
    key: 'availabilitySla', name: '可用性 SLA', dim: 'D', unit: '%', direction: 'up',
    target: 0.9995, warn: 0.995, fail: 0.99, weight: 0.16, digits: 2, redline: 0.99,
    formula: '窗口内接口可用时长 ÷ 总时长（不可用=连续 5xx 或无响应 >1min）',
    source: '拨测 + 网关熔断记录', mcpField: 'api.availability_sla',
    causes: ['供应商服务不可用', '网络链路抖动', '限流被触发视为不可用'],
  }),
  M({
    key: 'http5xxRate', name: '5xx 返回率', dim: 'D', unit: '%', direction: 'down',
    target: 0.001, warn: 0.005, fail: 0.02, weight: 0.12, digits: 3,
    formula: '供应商返回 5xx 的次数 ÷ 调用总数', source: '网关状态码统计', mcpField: 'api.http_5xx_rate',
    causes: ['供应商服务过载', '依赖下游超时', '发布窗口'],
  }),
  M({
    key: 'rateLimitHitRate', name: '限流命中率', dim: 'D', unit: '%', direction: 'down',
    target: 0.001, warn: 0.008, fail: 0.03, weight: 0.08, digits: 3,
    formula: '返回 429 / 供应商配额拒绝的次数 ÷ 调用总数', source: '网关限流日志',
    mcpField: 'api.rate_limit_hit_rate',
    causes: ['我方 QPS 超出供应商配额', '缓存命中率下降导致回源暴增', '预热任务与实时流量争抢配额'],
  }),
  M({
    key: 'roomTypeMatchRate', name: '房型匹配率', dim: 'D', unit: '%', direction: 'up',
    target: 0.97, warn: 0.92, fail: 0.85, weight: 0.14,
    formula: '成功映射到平台标准房型的供应商房型 ÷ 供应商在线房型', source: '内容中台映射表',
    mcpField: 'content.room_type_match_rate',
    causes: ['供应商房型命名不规范', '床型/景观字段缺失', '重复房型未合并', '新增房型未走映射流程'],
  }),
  M({
    key: 'mappingFailShare', name: '映射错误致下单失败占比', dim: 'D', unit: '%', direction: 'down',
    target: 0.02, warn: 0.06, fail: 0.12, weight: 0.1,
    formula: '因房型码不存在/映射串档导致的下单失败 ÷ 下单失败总数', source: '错误码归因表',
    mcpField: 'booking.fail_share_mapping',
    causes: ['房型码变更未同步', '映射关系过期', '同一房型多码冲突'],
  }),
  M({
    key: 'contentCompleteness', name: '静态信息完整度', dim: 'D', unit: '%', direction: 'up',
    target: 0.95, warn: 0.88, fail: 0.78, weight: 0.1,
    formula: '图片/设施/政策/儿童/入住须知 5 类必填字段的加权填充率', source: '内容中台字段扫描',
    mcpField: 'content.completeness_score',
    causes: ['供应商未推送字段', '图片版权缺失', '退改政策文本未结构化'],
  }),

  // ---------- E 业务表现（次要参考） ----------
  M({
    key: 'conversionRate', name: '询价→下单转化率', dim: 'E', unit: '%', direction: 'up',
    target: 0.012, warn: 0.006, fail: 0.002, weight: 0.35, digits: 3,
    formula: '下单成功数 ÷ 有效询价请求数', source: '埋点 + 订单流水', mcpField: 'biz.conversion_rate',
    causes: ['有价率低', '价格无优势', '确认时效差'],
  }),
  M({
    key: 'activeHotelRate', name: '动销酒店率', dim: 'E', unit: '%', direction: 'up',
    target: 0.55, warn: 0.4, fail: 0.25, weight: 0.25,
    formula: '窗口内产生 ≥1 单的酒店 ÷ 在线酒店数', source: '订单流水 × 静态库', mcpField: 'biz.active_hotel_rate',
    causes: ['长尾资源无价格', '映射失效', '流量分配策略'],
  }),
  M({
    key: 'refundRate', name: '退款率', dim: 'E', unit: '%', direction: 'down',
    target: 0.05, warn: 0.1, fail: 0.18, weight: 0.2,
    formula: '发生退款的订单 ÷ 已确认订单', source: '结算流水', mcpField: 'biz.refund_rate',
    causes: ['取消政策', '到店无房赔付', '价格争议'],
  }),
  M({
    key: 'roomNightGrowth', name: '间夜环比增长', dim: 'E', unit: '%', direction: 'up',
    target: 0.05, warn: -0.05, fail: -0.2, weight: 0.2,
    formula: '(本期间夜 - 上期间夜) ÷ 上期间夜', source: '订单流水', mcpField: 'biz.room_night_growth',
    causes: ['资源质量下降', '流量分配变化', '季节性'],
  }),
  // 体量类：不参与评分，仅作品牌/规模背景
  M({ key: 'orderVolume', name: '订单量', dim: 'E', unit: 'count', scored: false, mcpField: 'biz.order_count' }),
  M({ key: 'roomNights', name: '间夜量', dim: 'E', unit: 'count', scored: false, mcpField: 'biz.room_nights' }),
  M({ key: 'gmv', name: 'GMV', dim: 'E', unit: 'cny', scored: false, mcpField: 'biz.gmv' }),
  M({ key: 'leadtimeAvg', name: '平均预订提前期', dim: 'E', unit: 'day', scored: false, digits: 1, mcpField: 'biz.avg_leadtime_days' }),
  M({ key: 'losAvg', name: '平均连住 LOS', dim: 'E', unit: 'day', scored: false, digits: 2, mcpField: 'biz.avg_los' }),
  M({ key: 'quoteVolume', name: '询价请求量', dim: 'E', unit: 'count', scored: false, mcpField: 'biz.quote_request_count' }),
];

export const METRIC_MAP = Object.fromEntries(METRICS.map((m) => [m.key, m]));
export const scoredMetrics = (dim) => METRICS.filter((m) => m.dim === dim && m.scored !== false);
export const dimMetrics = (dim) => METRICS.filter((m) => m.dim === dim);

// 红线规则：任一触发 → 等级封顶 C
export const REDLINES = [
  { metric: 'shopOutRate', label: '到店无房率超过 0.30%', threshold: 0.003, op: 'gt' },
  { metric: 'availabilitySla', label: '接口可用性低于 99%', threshold: 0.99, op: 'lt' },
  { metric: 'priceAccuracyRate', label: '查验价准确率低于 85%', threshold: 0.85, op: 'lt' },
  { metric: 'bookingFailureRate', label: '订单失败率高于 8%', threshold: 0.08, op: 'gt' },
];

export const FUNNEL_STAGES = [
  { key: 'quote', label: '询价请求', desc: '平台向供应商发起的有效询价', base: 1 },
  { key: 'priced', label: '有价返回', desc: '至少返回 1 个有效可售价', metric: 'pricedRoomRate', loss: 'noPriceReturnRate' },
  { key: 'cached', label: '命中缓存', desc: '走缓存快速返回（体验最优分支）', metric: 'cacheHitRate' },
  { key: 'detail', label: '进入详情', desc: '用户点击进入房型详情', baseMetric: 'detailEnterRate' },
  { key: 'verified', label: '验价一致', desc: '下单前验价与报价一致', metric: 'priceAccuracyRate' },
  { key: 'booked', label: '下单成功', desc: '供应商受理下单请求', metric: 'bookingSuccessStage' },
  { key: 'confirmed', label: '确认成功', desc: '拿到确认号且未被关闭', metric: 'confirmRate' },
];

// 技术链路异常 → 建议模板（导出报告与诊断页共用）
export const RECOMMENDATIONS = {
  priceAccuracyRate: {
    supplier: ['收敛调价推送频次并在价格变更时主动回调我方失效接口', '明确含税/促销价拆分口径，避免验价基准不一致'],
    ours: ['将价格缓存 TTL 按「入住日临近度 + 热销度」分层，当日入住强制走实时源', '验价前置：详情页停留 >N 秒或提交订单前先做轻量验价', '对价差 >3% 的房型打陈旧标记并临时降级展示'],
    biz: ['把验价准确率写入 SLA 条款，低于 92% 触发流量降权'],
  },
  cacheStaleRate: {
    supplier: ['提供价格/库存变更推送（webhook）而非仅轮询'],
    ours: ['缩短高热度房型 TTL 并引入版本号失效', '命中缓存后按概率抽检回源校准'],
    biz: ['无'],
  },
  bookingFailureRate: {
    supplier: ['规范错误码语义，区分"真无房"与"系统异常"', '保障下单接口幂等，支持安全重试', '修复 5003 库存校验集中失败的酒店清单'],
    ours: ['对可重试错误做指数退避重试（上限 2 次）并埋点', '失败率 >阈值时自动熔断该酒店询价流量', '将下单失败原因回灌供应商形成整改工单'],
    biz: ['连续两周失败率 >5% 的供应商削减流量分配'],
  },
  roomTypeMatchRate: {
    supplier: ['提供标准房型码或补充床型/面积/景观字段', '合并重复房型并冻结已下线房型码'],
    ours: ['上线房型匹配模型复检低置信度映射', '对未匹配房型停止售卖并进入映射待办队列'],
    biz: ['要求供应商承诺映射时效（T+1）'],
  },
  closeOutRate: {
    supplier: ['开放分房型库存而非整酒店关房', '展会/旺季提前同步满房计划'],
    ours: ['满房标记设置短 TTL，避免长时间假性无价', '对连续满房酒店降低询价频次以节省配额'],
    biz: ['无'],
  },
  availabilitySla: {
    supplier: ['提供可用性月度报告与故障复盘（RCA）', '发布窗口提前 24h 通知我方'],
    ours: ['熔断 + 降级到缓存报价，保障用户侧可用', '按供应商可用性动态调整超时阈值'],
    biz: ['将可用性纳入供应商分级考核'],
  },
  shopOutRate: {
    supplier: ['立即排查到店无房订单对应酒店的保留房与 PMS 同步', '建立到店无房应急预案与先行赔付通道'],
    ours: ['对高风险（假性可售）酒店开启下单前实时二次确认', '上线"确认后变更"监控，自动告警'],
    biz: ['按合同追偿并暂停涉事酒店售卖'],
  },
  queryP95: {
    supplier: ['优化批量询价接口性能，给出 P95 承诺'],
    ours: ['批量询价拆分并发', '慢查询降级为缓存返回 + 异步校准'],
    biz: ['无'],
  },
  rateLimitHitRate: {
    supplier: ['上调询价配额或提供批量接口'],
    ours: ['提高缓存命中率以降低回源 QPS', '预热任务错峰执行'],
    biz: ['谈判配额'],
  },
  instantConfirmRate: {
    supplier: ['提升直连自动确认覆盖比例，减少人工确认房型', '保障夜间无人时段的回调时效'],
    ours: ['确认状态轮询改为推送优先、轮询兜底', '对慢确认订单前置展示"确认中"提示降低取消'],
    biz: ['对人工确认占比高的资源做流量分层'],
  },
};
