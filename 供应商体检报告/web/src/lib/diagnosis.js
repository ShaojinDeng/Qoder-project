// 问题引擎：评分 + 异常 → 问题清单（含等级、影响面估算、根因链路、建议）
import { METRICS, METRIC_MAP, RECOMMENDATIONS, DIMENSIONS } from '../data/metricDefinitions.js';
import { detectAnomalies, breachStreak, periodChange } from './anomaly.js';

const fmtPct = (v, d = 1) => (v * 100).toFixed(d) + '%';

const IMPACT_BASE = {
  priceAccuracyRate: (a, ctx) => Math.round(a.quoteVolume * (1 - a.priceAccuracyRate) * 0.02),
  cacheHitRate: (a, ctx) => Math.round(a.quoteVolume * (a.originFetchRate ?? 0.2) * 0.3),
  bookingFailureRate: (a, ctx) => Math.round(a.orderVolume * a.bookingFailureRate),
  pricedRoomRate: (a, ctx) => Math.round(a.onlineHotels * (1 - a.pricedRoomRate) * 3.2),
  roomTypeMatchRate: (a, ctx) => Math.round(a.orderVolume * (a.mappingFailShare ?? 0.03)),
  shopOutRate: (a, ctx) => Math.round(a.orderVolume * a.shopOutRate * 4),
};

function severityOf(m, value, score, streak, change) {
  const breached = m.direction === 'up' ? value < m.warn : value > m.warn;
  if (m.redline != null && (m.direction === 'up' ? value < m.redline : value > m.redline)) return 'P0';
  if (score < 45 || streak >= 7) return 'P1';
  if (score < 62 || streak >= 5) return 'P1';
  if (score < 78 || (change?.worse && Math.abs(change.pct ?? 0) > 0.15) || (breached && streak >= 3)) return 'P2';
  return 'P3';
}

function rootCauseChain(m, a, dataset) {
  const hot = (dataset.hotels || []).slice(0, 18);
  const chain = [{ label: `${m.name} ${fmtPct(a[m.key] ?? 0, 2)}（目标 ${fmtPct(m.target, 1)}）`, level: 0 }];
  const topErr = (dataset.errorCodes || [])[0];
  switch (m.key) {
    case 'priceAccuracyRate':
      chain.push({ label: `缓存污染率 ↑至 ${fmtPct(a.cacheStaleRate ?? 0, 1)}，平均缓存年龄 ${Math.round(a.cacheAgeAvg ?? 0)} 分钟`, level: 1 });
      chain.push({ label: `命中率 ${fmtPct(a.cacheHitRate ?? 0, 1)} 虚高，${hot.length ? `集中 ${Math.min(18, hot.length)} 家高流量酒店` : ''}`, level: 2 });
      chain.push({ label: '根因：当日入住价格未走实时源，缓存 TTL 策略过宽', level: 3, root: true });
      break;
    case 'bookingFailureRate':
      chain.push({ label: topErr ? `错误码 ${topErr.code} ${topErr.name} 占失败 ${fmtPct(topErr.share, 0)}` : '失败原因分散', level: 1 });
      chain.push({ label: `验价不一致致失败占比 ${fmtPct(a.priceMismatchFailShare ?? 0, 1)}；满房率 ${fmtPct(a.closeOutRate ?? 0, 1)}`, level: 2 });
      chain.push({ label: `集中 ${Math.min(18, hot.length || 18)} 家酒店 + 当日/次日入住`, level: 2 });
      chain.push({ label: '根因：库存增量同步积压导致假性可售', level: 3, root: true });
      break;
    case 'cacheHitRate':
      chain.push({ label: `回源率 ↑${fmtPct(a.originFetchRate ?? 0, 1)}，限流命中率 ${fmtPct(a.rateLimitHitRate ?? 0, 2)}`, level: 1 });
      chain.push({ label: '无价返回率被 429 误判抬高', level: 2 });
      chain.push({ label: '根因：缓存键含人数维度导致碎片化 + 预热覆盖率不足', level: 3, root: true });
      break;
    case 'pricedRoomRate':
      chain.push({ label: `T+30 有价率 ${fmtPct(a.t30PricedRate ?? 0, 1)}，当日入住有价率 ${fmtPct(a.lastMinutePricedRate ?? 0, 1)}`, level: 1 });
      chain.push({ label: `房型匹配率 ${fmtPct(a.roomTypeMatchRate ?? 0, 1)}，未映射房型无法开价`, level: 2 });
      chain.push({ label: '根因：供应商库存/价格推送断流 + 远期价格计划未开放', level: 3, root: true });
      break;
    case 'roomTypeMatchRate':
      chain.push({ label: `映射错误致下单失败占比 ${fmtPct(a.mappingFailShare ?? 0, 1)}`, level: 1 });
      chain.push({ label: `错误码 9002 房型码不存在 ${(dataset.errorCodes || []).find((e) => e.code === '9002')?.count ?? 0} 次`, level: 2 });
      chain.push({ label: '根因：CM 侧房型重命名未同步映射表', level: 3, root: true });
      break;
    case 'availabilitySla':
    case 'http5xxRate':
      chain.push({ label: `询价 P95 ${Math.round(a.queryP95 ?? 0)}ms / P99 ${Math.round(a.queryP99 ?? 0)}ms`, level: 1 });
      chain.push({ label: `超时率 ${fmtPct(a.timeoutRate ?? 0, 2)}，可重试错误占比 ${fmtPct(a.retryableErrorShare ?? 0, 0)}`, level: 2 });
      chain.push({ label: '根因：供应商服务发布/依赖下游过载，故障窗口未提前通知', level: 3, root: true });
      break;
    case 'shopOutRate':
      chain.push({ label: `拒单率 ${fmtPct(a.sellerRejectRate ?? 0, 2)}，确认时长 ${Math.round(a.avgConfirmMinutes ?? 0)} 分钟`, level: 1 });
      chain.push({ label: `假性可售（满房率 ${fmtPct(a.closeOutRate ?? 0, 1)} 与推送时效不匹配）`, level: 2 });
      chain.push({ label: '根因：涉事酒店 PMS 未直连，手工房态未同步', level: 3, root: true });
      break;
    default:
      chain.push({ label: `同维度关联指标：${DIMENSIONS.find((d) => d.id === m.dim)?.name}`, level: 1 });
      chain.push({ label: m.causes?.[0] ?? '需结合明细进一步归因', level: 2 });
      chain.push({ label: '根因：待与供应商联合排查', level: 3, root: true });
  }
  return chain;
}

export function buildIssues(dataset) {
  const { agg, metrics, supplier } = dataset;
  const ctx = { onlineHotels: supplier.onlineHotels };
  const issues = [];
  for (const m of METRICS) {
    if (m.scored === false) continue;
    const node = metrics[m.key];
    if (!node) continue;
    const value = agg[m.key];
    const score = value == null ? null : (m.direction === 'up'
      ? value >= m.target ? 95 : value <= m.fail ? 15 : 55 : value <= m.target ? 95 : value >= m.fail ? 15 : 55);
    const streak = breachStreak(node.series, m);
    const anomalies = detectAnomalies(node.series, m.direction);
    const change = periodChange(value, dataset.previous?.agg?.[m.key], m.key);
    const breach = m.direction === 'up' ? value < m.warn : value > m.warn;
    if (!breach && streak < 4 && !anomalies.length) continue;
    const sev = severityOf(m, value, score, streak, change);
    const impactFn = IMPACT_BASE[m.key];
    const impact = impactFn ? impactFn({ ...agg, ...ctx }, ctx) : Math.round(agg.orderVolume * 0.02);
    issues.push({
      id: `${supplier.id}-${m.key}`,
      metric: m.key, metricName: m.name, dim: m.dim, dimName: DIMENSIONS.find((d) => d.id === m.dim)?.name,
      value, target: m.target, unit: m.unit, severity: sev, score,
      streak, change,
      anomalyCount: anomalies.length,
      window: anomalies[0] ? { start: anomalies[0].start || anomalies[0].date, end: anomalies[0].end || anomalies[0].date } : null,
      impact, impactUnit: m.key === 'pricedRoomRate' ? '受影响房型' : m.key === 'cacheHitRate' ? '额外回源请求' : '受影响请求/订单',
      evidence: m.causes?.slice(0, 3) || [],
      chain: rootCauseChain(m, agg, dataset),
      rec: RECOMMENDATIONS[m.key] || { supplier: ['联合排查并明确整改项'], ours: ['补充监控与告警阈值'], biz: ['纳入下期复盘跟踪'] },
      status: sev === 'P0' ? '待确认' : streak >= 5 ? '进行中' : '待确认',
      recurrence: false,
    });
  }
  const rank = { P0: 0, P1: 1, P2: 2, P3: 3 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity] || b.impact - a.impact);
}

export function buildSummary(dataset, model, issues) {
  const { agg } = dataset;
  const lines = [];
  const gradeTxt = `综合健康分 ${model.composite.toFixed(1)}，等级 ${model.grade.g}（${model.grade.label}）`;
  lines.push(model.capped ? `${gradeTxt}；触发红线（${model.redlines.map((r) => r.label).join('、')}），已封顶 C 级` : gradeTxt);
  if (model.staleFlag) {
    lines.push(`缓存命中率 ${fmtPct(agg.cacheHitRate, 1)} 虚高伴随验价准确率 ${fmtPct(agg.priceAccuracyRate, 1)} 下滑，存在"以陈旧换性能"的隐性风险，已扣 ${model.stalePenalty.toFixed(1)} 分`);
  }
  issues.slice(0, 3).forEach((it) => {
    const dir = it.change?.abs == null ? '' : `${it.change.abs > 0 ? '↑' : '↓'}${Math.abs(it.change.abs * (it.unit === '%' ? 100 : 1)).toFixed(it.unit === '%' ? 2 : 1)}${it.unit === '%' ? 'pp' : ''}`;
    lines.push(`${it.metricName} 本期 ${it.unit === '%' ? fmtPct(it.value, 2) : Math.round(it.value)}（${dir || '环比持平'}），${it.severity} 影响约 ${it.impact.toLocaleString('zh-CN')} ${it.impactUnit}，主因：${it.chain[it.chain.length - 1].label.replace('根因：', '')}`);
  });
  return lines;
}
