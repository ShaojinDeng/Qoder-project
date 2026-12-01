// 确定性 Mock 数据生成器（种子随机，同一输入永远得到同一结果）
// 真实接入时，仅需替换 services/metricsProvider.js 的实现，本文件可整体移除。

import { METRICS, METRIC_MAP } from './metricDefinitions.js';
import { SUPPLIER_MAP, hotelSample, ERROR_CODES } from './suppliers.js';

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (str) => {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

// 质量分 q → 指标基准值锚点：0→fail, 0.5→warn, 0.8→target, 1→优于目标
function baseFromQuality(m, q) {
  const better = m.unit === '%' ? (m.direction === 'up' ? Math.min(0.999, m.target + (1 - m.target) * 0.55) : Math.max(0, m.target * 0.45))
    : m.direction === 'up' ? m.target * 1.25 : m.target * 0.55;
  const worse = m.unit === '%' ? (m.direction === 'up' ? Math.max(0, m.target - (m.target - m.fail) * 1.15) : m.fail * 1.2)
    : m.direction === 'up' ? m.target * 0.7 : m.fail * 1.35;
  const anchors = m.direction === 'up'
    ? [[0, worse], [0.5, m.fail + (m.warn - m.fail) * 0.45], [0.65, m.warn], [0.8, m.target], [1, better]]
    : [[0, worse], [0.5, m.warn + (m.fail - m.warn) * 0.6], [0.65, m.warn], [0.8, m.target], [1, better]];
  const x = Math.max(0, Math.min(1, q));
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i], [x1, y1] = anchors[i + 1];
    if (x <= x1) { const r = x1 === x0 ? 0 : (x - x0) / (x1 - x0); return y0 + (y1 - y0) * r; }
  }
  return better;
}

const pctClamp = (v) => Math.max(0, Math.min(0.9999, v));
const isRate = (m) => m.unit === '%';

// 按供应商维度质量 + 指标维度生成基准
function qualityFor(supplier, m) {
  const q = supplier.quality[m.dim] ?? 0.6;
  // 业务维度 E 与供应商体量相关，不做质量映射
  if (m.dim === 'E') return Math.max(0.3, Math.min(1, q + 0.1));
  return Math.max(0.05, Math.min(1, q + (m.key.length % 7 - 3) * 0.012));
}

function applyScenario(m, base, sc, relDay, totalDays) {
  // relDay: 0 = 窗口首日
  const start = totalDays - sc.fromEnd;
  const end = start + sc.duration;
  if (relDay < start || relDay >= end) return 0;
  const p = (relDay - start) / Math.max(1, sc.duration - 1);
  if (sc.mode === 'step') return sc.magnitude;
  if (sc.mode === 'drift') return sc.magnitude * p;
  if (sc.mode === 'spike') return sc.magnitude * (0.35 + 0.65 * Math.exp(-Math.pow((p - 0.5) * 4, 2)) * 1.6);
  return 0;
}

const round = (v, digits) => {
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
};

/**
 * 生成一家供应商在 [end - days, end) 区间的技术指标数据集。
 * @param supplierId 供应商编码
 * @param days 时间窗口天数
 * @param offsetDays 向前平移（用于对比期），0 = 当前窗口
 */
export function buildSupplierDataset(supplierId, days, offsetDays = 0) {
  const supplier = SUPPLIER_MAP[supplierId];
  if (!supplier) return null;
  const rand = mulberry32(hash(supplierId + ':' + days));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (days - 1 - i) - offsetDays);
    return d.toISOString().slice(0, 10);
  });

  const metricSet = {};
  for (const m of METRICS) {
    if (m.scored === false) continue;
    const q = qualityFor(supplier, m);
    const base = baseFromQuality(m, q);
    // 轻微长期趋势（多数供应商平稳，个别缓慢劣化）
    const trend = (rand() - 0.55) * (isRate(m) ? 0.02 : base * 0.06);
    const noise = (rand() * 0.4 + 0.05) * (isRate(m) ? 0.012 : Math.max(base * 0.05, 8));
    const series = dates.map((date, i) => {
      const dow = new Date(date).getDay();
      const weekend = dow === 5 || dow === 6;
      let v = base + trend * (i / Math.max(1, days - 1)) + (rand() - 0.5) * noise * 2;
      if (isRate(m) && m.direction === 'down' && (m.key === 'closeOutRate' || m.key === 'noPriceReturnRate')) {
        v += weekend ? 0.012 : 0;
      }
      for (const sc of (supplier.scenarios || [])) {
        if (sc.metric !== m.key) continue;
        v += applyScenario(m, base, sc, i, days);
      }
      v = isRate(m) ? pctClamp(v) : Math.max(0, v);
      return { date, value: round(v, m.digits ?? (isRate(m) ? 4 : 1)) };
    });
    metricSet[m.key] = { metric: m, series, base, quality: q };
  }

  const agg = {};
  for (const key of Object.keys(metricSet)) {
    const { series } = metricSet[key];
    const mean = series.reduce((s, p) => s + p.value, 0) / series.length;
    agg[key] = round(mean, METRIC_MAP[key].digits ?? (isRate(METRIC_MAP[key]) ? 4 : 2));
  }

  // 体量派生：询价量、订单量、间夜、GMV
  const dailyQuotes = supplier.avgDailyQuotes * (1 + (rand() - 0.5) * 0.1);
  const dailyOrders = supplier.avgDailyOrders * (1 + (rand() - 0.5) * 0.12);
  const orders = Math.round(dailyOrders * days);
  const quotes = Math.round(dailyQuotes * days);
  const roomNights = Math.round(orders * supplier.avgLos);
  const gmv = Math.round(orders * supplier.avgPrice);
  const conv = orders / Math.max(1, quotes);

  Object.assign(agg, { orderVolume: orders, quoteVolume: quotes, roomNights, gmv, conversionRate: round(conv, 4) });

  // 漏斗派生
  const detailEnterRate = 0.18 + (agg.conversionRate ?? 0.01) * 9;
  const bookingSuccessStage = 1 - (agg.bookingFailureRate ?? 0.03);
  agg.detailEnterRate = round(Math.min(0.42, detailEnterRate), 4);
  agg.bookingSuccessStage = round(bookingSuccessStage, 4);
  agg.roomNightsPerOrder = supplier.avgLos;

  // 下单失败原因分布（按 bookingFailureRate × orders 分摊）
  const failures = Math.round(orders * (agg.bookingFailureRate ?? 0.03));
  const failShare = agg.priceMismatchFailShare ?? 0.1;
  const mappingShare = agg.mappingFailShare ?? 0.05;
  const weights = [
    ['5003', 0.30 + (agg.closeOutRate ?? 0) * 0.6],
    ['4091', failShare * 0.9 + 0.02],
    ['9002', mappingShare + 0.01],
    ['500', (agg.http5xxRate ?? 0.002) * 90],
    ['TIMEOUT', (agg.timeoutRate ?? 0.01) * 40],
    ['4221', 0.06],
    ['429', (agg.rateLimitHitRate ?? 0.002) * 60],
    ['9104', 0.05],
    ['4001', (1 - (agg.apiSuccessRate ?? 0.999)) * 20],
    ['5012', 0.04],
  ].map(([code, w]) => ({ code, w: Math.max(0.01, w) }));
  const wsum = weights.reduce((s, x) => s + x.w, 0);
  const errorCodes = weights.map((x) => {
    const meta = ERROR_CODES.find((e) => e.code === x.code);
    return { ...meta, count: Math.round(failures * (x.w / wsum)), share: round(x.w / wsum, 3) };
  }).sort((a, b) => b.count - a.count);

  // 酒店维度下钻
  const hotels = hotelSample(hash(supplierId) % 24, Math.min(24, Math.max(8, Math.round(supplier.onlineHotels / 120))))
    .map((h, i) => {
      const r = mulberry32(hash(supplierId + h.name))();
      const r2 = mulberry32(hash(h.name + supplierId))();
      const weight = 0.012 + r * 0.05;
      return {
        name: h.name, city: h.city, star: h.star,
        shareOfQuotes: round(weight, 3),
        priceAccuracy: round(pctClamp((agg.priceAccuracyRate ?? 0.95) + (r - 0.5) * 0.1), 4),
        bookingFailure: round(pctClamp((agg.bookingFailureRate ?? 0.03) * (0.35 + r2 * 2.4)), 4),
        cacheHit: round(pctClamp((agg.cacheHitRate ?? 0.75) + (r2 - 0.5) * 0.14), 4),
        closeOut: round(pctClamp((agg.closeOutRate ?? 0.08) * (0.4 + r * 2.2)), 4),
        roomMatch: round(pctClamp((agg.roomTypeMatchRate ?? 0.95) + (r - 0.5) * 0.12), 4),
        orders: Math.round(orders * weight),
      };
    }).sort((a, b) => b.orders - a.orders);

  // 事件轴：由注入场景自动生成，用于把指标拐点与事件对齐
  const events = (supplier.scenarios || [])
    .filter((sc) => sc.fromEnd <= days)
    .map((sc, i) => {
      const d = new Date(today); d.setDate(d.getDate() - sc.fromEnd - offsetDays);
      return {
        date: d.toISOString().slice(0, 10),
        type: sc.metric === 'availabilitySla' || sc.metric === 'http5xxRate' ? 'outage'
          : sc.metric === 'roomTypeMatchRate' || sc.metric === 'mappingFailShare' ? 'content'
            : sc.metric.startsWith('query') || sc.metric === 'timeoutRate' ? 'perf' : 'config',
        label: sc.note,
        metric: sc.metric,
        order: i,
      };
    });

  return { supplier, days, offsetDays, dates, metrics: metricSet, agg, errorCodes, hotels, events };
}

export const buildCompareDataset = (supplierId, days, mode) => {
  if (mode === 'yoy') return buildSupplierDataset(supplierId, days, days * 7);
  if (mode === 'none') return null;
  return buildSupplierDataset(supplierId, days, days);
};
