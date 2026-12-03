// 供应商元数据 + 异常场景注入（保证 Mock 可复现且问题可被规则引擎检出）
// quality: 各维度健康度 0~1，锚点映射 0→fail / 0.5→warn / 0.8→target / 1→优于目标
// scenarios: 技术链路异常注入（fromEnd=距今天数, duration=持续天数, mode=step|drift|spike, magnitude=绝对偏移，比率单位是小数）

export const SUPPLIERS = [
  {
    id: 'SUP1024', name: '寰宇直通 HotelDirect', tier: '核心', connect: '直连 API', region: '全国',
    onlineHotels: 4820, avgDailyOrders: 1620, avgDailyQuotes: 286000, avgLeadtime: 4.2, avgLos: 1.6, avgPrice: 486,
    quality: { A: 0.82, B: 0.76, C: 0.8, D: 0.85 },
    scenarios: [
      { metric: 'cacheHitRate', fromEnd: 26, duration: 12, mode: 'step', magnitude: 0.14, note: '缓存 TTL 全局放宽至 30min' },
      { metric: 'priceAccuracyRate', fromEnd: 26, duration: 12, mode: 'drift', magnitude: -0.075, note: 'TTL 放宽后报价陈旧' },
      { metric: 'cacheStaleRate', fromEnd: 25, duration: 11, mode: 'step', magnitude: 0.07, note: '命中但价格失效' },
      { metric: 'lastMinutePricedRate', fromEnd: 40, duration: 18, mode: 'drift', magnitude: -0.16, note: '当日房态推送延迟' },
    ],
  },
  {
    id: 'SUP2087', name: '云栖供应链 CloudStay', tier: '核心', connect: '直连 API', region: '华东/华南',
    onlineHotels: 3160, avgDailyOrders: 1180, avgDailyQuotes: 204000, avgLeadtime: 5.1, avgLos: 1.9, avgPrice: 552,
    quality: { A: 0.72, B: 0.84, C: 0.62, D: 0.78 },
    scenarios: [
      { metric: 'bookingFailureRate', fromEnd: 14, duration: 9, mode: 'step', magnitude: 0.055, note: '错误码 5003 库存校验失败激增' },
      { metric: 'priceMismatchFailShare', fromEnd: 14, duration: 9, mode: 'step', magnitude: 0.2, note: '验价不一致拦截' },
      { metric: 'shopOutRate', fromEnd: 22, duration: 16, mode: 'spike', magnitude: 0.0028, note: '3 单到店无房集中发生' },
      { metric: 'sellerRejectRate', fromEnd: 15, duration: 8, mode: 'step', magnitude: 0.022, note: '超售控制拒单' },
    ],
  },
  {
    id: 'SUP3312', name: '驿栈 ChannelPro', tier: '腰部', connect: 'Channel Manager', region: '全国',
    onlineHotels: 2410, avgDailyOrders: 430, avgDailyQuotes: 96000, avgLeadtime: 6.8, avgLos: 2.1, avgPrice: 398,
    quality: { A: 0.44, B: 0.52, C: 0.48, D: 0.4 },
    scenarios: [
      { metric: 'roomTypeMatchRate', fromEnd: 60, duration: 55, mode: 'drift', magnitude: -0.09, note: 'CM 侧房型重命名导致映射失效' },
      { metric: 'mappingFailShare', fromEnd: 30, duration: 22, mode: 'step', magnitude: 0.11, note: '房型码变更未同步' },
      { metric: 'pricedRoomRate', fromEnd: 45, duration: 30, mode: 'drift', magnitude: -0.1, note: '库存增量同步中断' },
      { metric: 'avgConfirmMinutes', fromEnd: 20, duration: 15, mode: 'step', magnitude: 26, note: '人工确认占比升高' },
    ],
  },
  {
    id: 'SUP4150', name: '远山国际 RoomLink', tier: '核心', connect: '直连 API', region: '一线/新一线',
    onlineHotels: 1980, avgDailyOrders: 980, avgDailyQuotes: 172000, avgLeadtime: 3.6, avgLos: 1.4, avgPrice: 742,
    quality: { A: 0.9, B: 0.88, C: 0.9, D: 0.92 },
    scenarios: [
      { metric: 'rateParityGap', fromEnd: 18, duration: 14, mode: 'step', magnitude: 0.055, note: '竞品直连降价，分销价未跟' },
    ],
  },
  {
    id: 'SUP5066', name: '锦城旅居 StayOne', tier: '腰部', connect: '直连 API', region: '西南/华中',
    onlineHotels: 1520, avgDailyOrders: 260, avgDailyQuotes: 61000, avgLeadtime: 7.2, avgLos: 2.4, avgPrice: 286,
    quality: { A: 0.58, B: 0.66, C: 0.56, D: 0.62 },
    scenarios: [
      { metric: 'queryP95', fromEnd: 10, duration: 7, mode: 'step', magnitude: 980, note: '供应商批量接口性能劣化' },
      { metric: 'timeoutRate', fromEnd: 10, duration: 7, mode: 'step', magnitude: 0.028, note: '回源超时' },
      { metric: 'http5xxRate', fromEnd: 9, duration: 6, mode: 'spike', magnitude: 0.018, note: '供应商发布故障' },
      { metric: 'availabilitySla', fromEnd: 9, duration: 6, mode: 'drift', magnitude: -0.009, note: '累计不可用 42 分钟' },
    ],
  },
  {
    id: 'SUP6721', name: '海岸数联 CoastSync', tier: '腰部', connect: 'Channel Manager', region: '华南/海南',
    onlineHotels: 880, avgDailyOrders: 190, avgDailyQuotes: 42000, avgLeadtime: 8.9, avgLos: 2.8, avgPrice: 612,
    quality: { A: 0.5, B: 0.42, C: 0.64, D: 0.55 },
    scenarios: [
      { metric: 'originFetchRate', fromEnd: 32, duration: 26, mode: 'step', magnitude: 0.26, note: '缓存键碎片化（含人数维度）' },
      { metric: 'cacheHitRate', fromEnd: 32, duration: 26, mode: 'drift', magnitude: -0.22, note: '命中率持续走低' },
      { metric: 'rateLimitHitRate', fromEnd: 30, duration: 24, mode: 'step', magnitude: 0.031, note: '回源暴增触发配额限制' },
      { metric: 'noPriceReturnRate', fromEnd: 28, duration: 20, mode: 'step', magnitude: 0.09, note: '429 被误判为无价' },
    ],
  },
  {
    id: 'SUP7830', name: '中原酒店集团 HenanHotels', tier: '长尾', connect: '静态导入', region: '华北',
    onlineHotels: 640, avgDailyOrders: 78, avgDailyQuotes: 18000, avgLeadtime: 9.4, avgLos: 1.8, avgPrice: 236,
    quality: { A: 0.34, B: 0.46, C: 0.36, D: 0.3 },
    scenarios: [
      { metric: 'contentCompleteness', fromEnd: 85, duration: 80, mode: 'drift', magnitude: -0.12, note: '静态导入字段缺失' },
      { metric: 'closeOutRate', fromEnd: 12, duration: 10, mode: 'step', magnitude: 0.14, note: '整酒店关房（假性满房）' },
      { metric: 'instantConfirmRate', fromEnd: 40, duration: 35, mode: 'drift', magnitude: -0.28, note: '全量人工确认' },
    ],
  },
  {
    id: 'SUP8412', name: '岭南精选 SouthSelect', tier: '腰部', connect: '直连 API', region: '华南',
    onlineHotels: 1120, avgDailyOrders: 310, avgDailyQuotes: 68000, avgLeadtime: 5.6, avgLos: 1.7, avgPrice: 468,
    quality: { A: 0.84, B: 0.8, C: 0.82, D: 0.8 },
    scenarios: [
      { metric: 'priceChangeFreq', fromEnd: 16, duration: 13, mode: 'step', magnitude: 11, note: 'RMS 系统上线高频调价' },
      { metric: 'priceAccuracyRate', fromEnd: 16, duration: 13, mode: 'drift', magnitude: -0.035, note: '调价未推送失效' },
    ],
  },
  {
    id: 'SUP9105', name: '西湖文旅 WestLakeTravel', tier: '长尾', connect: 'Channel Manager', region: '华东',
    onlineHotels: 420, avgDailyOrders: 24, avgDailyQuotes: 9600, avgLeadtime: 6.1, avgLos: 2.0, avgPrice: 528,
    quality: { A: 0.66, B: 0.6, C: 0.7, D: 0.68 },
    scenarios: [
      { metric: 't30PricedRate', fromEnd: 50, duration: 44, mode: 'drift', magnitude: -0.22, note: '远期仅开放 14 天价格计划' },
    ],
  },
  {
    id: 'SUP1180', name: '新接入·星辰酒店 StarInn', tier: '长尾', connect: '直连 API', region: '全国',
    onlineHotels: 96, avgDailyOrders: 0.3, avgDailyQuotes: 2400, avgLeadtime: 3.1, avgLos: 1.3, avgPrice: 396,
    quality: { A: 0.78, B: 0.72, C: 0.75, D: 0.7 },
    scenarios: [
      { metric: 'roomTypeMatchRate', fromEnd: 25, duration: 20, mode: 'drift', magnitude: -0.18, note: '新签酒店房型未完成映射' },
    ],
  },
  {
    id: 'SUP2244', name: '北方商旅 NorthBizTravel', tier: '核心', connect: '直连 API', region: '华北/东北',
    onlineHotels: 2760, avgDailyOrders: 870, avgDailyQuotes: 158000, avgLeadtime: 2.8, avgLos: 1.3, avgPrice: 436,
    quality: { A: 0.76, B: 0.7, C: 0.74, D: 0.8 },
    scenarios: [
      { metric: 'lastMinutePricedRate', fromEnd: 8, duration: 6, mode: 'step', magnitude: -0.19, note: '当日入住实时源开关误关' },
      { metric: 'priceAccuracyRate', fromEnd: 8, duration: 6, mode: 'drift', magnitude: -0.04, note: '当日价格回退到陈旧缓存' },
    ],
  },
  {
    id: 'SUP3690', name: '海纳百城 CityChain', tier: '腰部', connect: '直连 API', region: '全国',
    onlineHotels: 1680, avgDailyOrders: 390, avgDailyQuotes: 84000, avgLeadtime: 4.9, avgLos: 1.5, avgPrice: 352,
    quality: { A: 0.86, B: 0.9, C: 0.88, D: 0.86 },
    scenarios: [],
  },
  {
    id: 'SUP4508', name: '境外亚太 AsiaPacificHub', tier: '腰部', connect: '直连 API', region: '境外',
    onlineHotels: 1340, avgDailyOrders: 145, avgDailyQuotes: 39000, avgLeadtime: 21.4, avgLos: 2.6, avgPrice: 812,
    quality: { A: 0.68, B: 0.58, C: 0.66, D: 0.6 },
    scenarios: [
      { metric: 'queryP99', fromEnd: 20, duration: 16, mode: 'drift', magnitude: 2400, note: '跨境链路 RTT 升高' },
      { metric: 'rateParityGap', fromEnd: 55, duration: 40, mode: 'drift', magnitude: 0.06, note: '境外批发价高于直连' },
    ],
  },
  {
    id: 'SUP5877', name: '山城酒店联萌 MountainCity', tier: '长尾', connect: '静态导入', region: '西南',
    onlineHotels: 520, avgDailyOrders: 96, avgDailyQuotes: 21000, avgLeadtime: 8.1, avgLos: 2.2, avgPrice: 214,
    quality: { A: 0.4, B: 0.55, C: 0.44, D: 0.42 },
    scenarios: [
      { metric: 'apiSuccessRate', fromEnd: 18, duration: 12, mode: 'drift', magnitude: -0.018, note: '鉴权 token 频繁过期' },
      { metric: 'lowestPriceSellRate', fromEnd: 35, duration: 30, mode: 'drift', magnitude: -0.2, note: '价格优势丧失' },
    ],
  },
];

export const SUPPLIER_MAP = Object.fromEntries(SUPPLIERS.map((s) => [s.id, s]));

// 供应商侧酒店样本（用于下钻：定位问题集中在少数酒店）
const HOTEL_SEEDS = [
  ['星港湾大酒店', '深圳', 4.8], ['梧桐里设计酒店', '上海', 4.6], ['云澜山居', '杭州', 4.7],
  ['北辰商务酒店', '北京', 4.3], ['江畔轻居', '南京', 4.5], ['锦里院子', '成都', 4.6],
  ['海悦湾度假酒店', '三亚', 4.8], ['鼓浪屿别院', '厦门', 4.5], ['长安驿酒店', '西安', 4.2],
  ['珠江新城公寓', '广州', 4.4], ['太湖澜舍', '苏州', 4.6], ['洪楼雅集', '武汉', 4.1],
  ['磁器口客栈', '重庆', 4.3], ['天安堂酒店', '天津', 4.0], ['西岭宿集', '昆明', 4.5],
  ['北戴河澜庭', '秦皇岛', 4.4], ['鼓中心智选', '大连', 4.2], ['五四湾酒店', '青岛', 4.5],
  ['梅溪湖轻寓', '长沙', 4.3], [' Curtain 湾畔', '福州', 4.4], ['中原福塔酒店', '郑州', 4.1],
  ['悦禧大饭店', '合肥', 4.2], ['澜山墅', '贵阳', 4.6], ['滨海壹號', '宁波', 4.5],
];

export const hotelSample = (idx, count = 24) =>
  Array.from({ length: count }, (_, i) => {
    const s = HOTEL_SEEDS[(i + idx) % HOTEL_SEEDS.length];
    return { name: s[0], city: s[1], star: s[2] };
  });

// 下单失败错误码字典（供应商接口返回码）
export const ERROR_CODES = [
  { code: '5003', name: '库存校验失败（房量已耗尽）', retryable: false },
  { code: '4091', name: '价格与下单价不一致', retryable: false },
  { code: '9002', name: '房型码不存在或已下线', retryable: false },
  { code: '500', name: '供应商服务内部错误', retryable: true },
  { code: 'TIMEOUT', name: '下单接口调用超时', retryable: true },
  { code: '4221', name: '必填字段校验不通过', retryable: false },
  { code: '429', name: '触发供应商配额限流', retryable: true },
  { code: '9104', name: '入住人信息与证件规则冲突', retryable: false },
  { code: '4001', name: '鉴权失败 / token 过期', retryable: true },
  { code: '5012', name: '日期超出可售范围', retryable: false },
];
