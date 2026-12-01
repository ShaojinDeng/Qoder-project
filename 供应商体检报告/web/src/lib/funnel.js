// 技术链路漏斗：询价 → 有价 → 缓存 → 详情 → 验价一致 → 下单 → 确认
import { FUNNEL_STAGES } from '../data/metricDefinitions.js';

const STAGE_REASONS = {
  priced: [
    { label: '无价返回（价格计划未覆盖）', metric: 'noPriceReturnRate', factor: 0.45 },
    { label: '满房 close-out', metric: 'closeOutRate', factor: 0.4 },
    { label: '房型映射失效', metric: 'mappingFailShare', factor: 0.15 },
  ],
  cached: [
    { label: '长尾酒店未预热', metric: 'originFetchRate', factor: 0.5 },
    { label: '缓存键碎片化（含人数/床型）', metric: 'originFetchRate', factor: 0.3 },
    { label: '主动失效风暴 / TTL 过短', metric: 'originFetchRate', factor: 0.2 },
  ],
  detail: [
    { label: '列表页无最低价可展示', metric: 'lowestPriceSellRate', factor: 0.4 },
    { label: '价格无竞争优势（渠道价差）', metric: 'rateParityGap', factor: 0.35 },
    { label: '静态信息不完整', metric: 'contentCompleteness', factor: 0.25 },
  ],
  verified: [
    { label: '缓存价格陈旧', metric: 'cacheStaleRate', factor: 0.45 },
    { label: '供应商高频调价', metric: 'priceChangeFreq', factor: 0.3 },
    { label: '促销/含税口径不一致', metric: 'priceSpreadOver3', factor: 0.25 },
  ],
  booked: [
    { label: '库存校验失败 5003', metric: 'closeOutRate', factor: 0.34 },
    { label: '价格不一致被拦截 4091', metric: 'priceMismatchFailShare', factor: 0.28 },
    { label: '接口超时 / 5xx', metric: 'timeoutRate', factor: 0.24 },
    { label: '配额限流 429', metric: 'rateLimitHitRate', factor: 0.14 },
  ],
  confirmed: [
    { label: '超时未确认被取消', metric: 'avgConfirmMinutes', factor: 0.42 },
    { label: '供应商主动拒单', metric: 'sellerRejectRate', factor: 0.34 },
    { label: '到店无房 / 确认后关闭', metric: 'shopOutRate', factor: 0.24 },
  ],
};

export function buildFunnel(agg, quotes) {
  const rates = {
    priced: agg.pricedRoomRate ?? 0.9,
    cached: agg.cacheHitRate ?? 0.7,
    detail: agg.detailEnterRate ?? 0.2,
    verified: agg.priceAccuracyRate ?? 0.95,
    booked: agg.bookingSuccessStage ?? 0.97,
    confirmed: agg.confirmRate ?? 0.98,
  };
  const counts = [quotes];
  for (let i = 1; i < FUNNEL_STAGES.length; i++) {
    counts.push(counts[i - 1] * (rates[FUNNEL_STAGES[i].key] ?? 1));
  }
  return FUNNEL_STAGES.map((s, i) => {
    const inCount = counts[i];
    const outCount = i < FUNNEL_STAGES.length - 1 ? counts[i + 1] : counts[i];
    const next = FUNNEL_STAGES[i + 1];
    const passRate = next ? outCount / Math.max(1, inCount) : null;
    const loss = next ? inCount - outCount : 0;
    const reasons = (STAGE_REASONS[next?.key] || []).map((r) => {
      const mv = agg[r.metric] ?? 0;
      const scale = r.metric === 'priceChangeFreq' || r.metric === 'avgConfirmMinutes'
        ? Math.min(1, mv / 20) : mv;
      return { label: r.label, count: Math.round(loss * r.factor), share: r.factor, driver: r.metric, driverValue: round(mv, 4), scale: round(Math.min(1, scale * 3), 2) };
    });
    return {
      key: s.key, label: s.label, desc: s.desc,
      inCount: Math.round(inCount), outCount: Math.round(outCount),
      passRate: next ? passRate : null, loss: Math.round(loss),
      lossShare: next ? loss / Math.max(1, counts[0]) : 0,
      reasons,
    };
  });
}

const round = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p; };

export const worstStage = (funnel) => {
  const list = funnel.filter((s) => s.passRate != null);
  const w = list.reduce((a, b) => (b.passRate < a.passRate ? b : a), list[0]);
  if (w) w.link = `${w.label} → ${(funnel[funnel.indexOf(w) + 1] || {}).label || ''}`;
  return w;
};
