import { worstStage } from '../lib/funnel.js';
import { scatter, hbars, lineChart, funnelViz } from '../components/charts.js';
import { fmtCompact, fmtPct } from '../lib/format.js';
import { METRIC_MAP, FUNNEL_STAGES } from '../data/metricDefinitions.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderFunnelPage({ state, active: a }) {
  const f = a.funnel, cmp = a.prevFunnel;
  const w = worstStage(f);
  const endRate = (f[f.length - 1].inCount) / f[0].inCount;

  const stageCards = f.filter((s) => s.passRate != null).map((s) => `
    <div class="card tight tone-${s.passRate >= 0.9 ? 'good' : s.passRate >= 0.6 ? 'warn' : s.passRate >= 0.3 ? 'bad' : 'danger'}">
      <h3>${esc(nextLabel(s.key))}<span class="hint">转化率 ${fmtPct(s.passRate, 1)}</span></h3>
      ${hbars(s.reasons.map((r) => ({ label: r.label, value: r.count, text: `${fmtCompact(r.count)} · ${fmtPct(r.share, 0)}`, color: 'var(--tone)' })))}
      <div class="small muted">驱动指标：${s.reasons.map((r) => `<button class="btn sm ghost" data-metric="${r.driver}">${esc(METRIC_MAP[r.driver]?.name || r.driver)}</button>`).join(' ')}</div>
    </div>`).join('');

  const pts = a.dataset.hotels.map((h) => ({
    name: `${h.name}（${h.city}）`, x: h.cacheHit, y: h.priceAccuracy,
    r: 3 + Math.min(9, Math.sqrt(h.orders) / 2.2),
    color: h.priceAccuracy < 0.92 ? 'var(--danger)' : h.cacheHit > 0.85 ? 'var(--warn)' : 'var(--site-accent)',
  }));

  const accSeries = a.dataset.metrics.priceAccuracyRate?.series || [];
  const hitSeries = a.dataset.cacheHitRate || a.dataset.metrics.cacheHitRate?.series || [];
  const dual = [
    { name: '查验价准确率', color: '#0f766e', points: accSeries.map((p) => ({ date: p.date, value: p.value })) },
    { name: '缓存命中率', color: '#1d4ed8', points: (hitSeries || []).map((p) => ({ date: p.date, value: p.value })) },
  ];

  return `<div class="view-head"><h2>技术链路漏斗</h2>
      <p>询价 → 有价 → 缓存 → 详情 → 验价一致 → 下单 → 确认，端到端转化 ${fmtPct(endRate, 3)}</p>
      <span class="badge tone-${w.passRate >= 0.6 ? 'warn' : 'danger'}">最薄弱环节：${esc(w.label)} ${fmtPct(w.passRate, 1)}</span></div>

    <div class="card"><h3>链路转化全景<span class="hint">${state.compare !== 'none' ? '虚值=对比期同段转化率' : '未开启对比'}</span></h3>
      ${funnelViz(f, { compare: cmp })}
      <div class="notice tone-info" style="margin-top:10px">说明：「命中缓存」并非损耗而是分支——命中即快速返回，未命中回源。此处按“体验最优路径”折算，回源部分的真实损耗体现在后续「验价一致」环节（缓存陈旧导致价差）。
      </div></div>

    <div class="grid g-2">
      <div class="card"><h3>验价准确率 × 缓存命中率 关联<span class="hint">右下象限＝高命中但价格陈旧</span></h3>
        ${scatter(pts, {
          xLabel: '缓存命中率', yLabel: '查验价准确率', size: 250,
          quadrants: [{ x0: 0.85, x1: 1.02, y0: -0.1, y1: 0.92, color: '#cf3b31', label: '陈旧高风险区' }, { x0: -0.1, x1: 0.6, y0: 0.96, y1: 1.05, color: '#0f9d76', label: '低命中高准确' }],
        })}
        <div class="small muted">样本：${esc(a.supplier.name)} Top ${pts.length} 流量酒店；气泡大小≈间夜量</div>
      </div>
      <div class="card"><h3>两条曲线的此消彼长<span class="hint">近 ${state.days} 天</span></h3>
        ${lineChart(dual, { height: 236, yFmt: (v) => fmtPct(v, 0), events: a.dataset.events, anomalies: (a.dataset.metrics.priceAccuracyRate?.anomalies || []) })}
        <div class="small muted">当命中率抬升而验价准确率同步下探时，优先怀疑 TTL 策略而非供应商价格源。</div>
      </div>
    </div>

    <div class="section-title">分段漏损归因</div>
    <div class="grid g-3">${stageCards}</div>

    <div class="card"><h3>下单失败错误码分布<span class="hint">共 ${fmtCompact(a.dataset.errorCodes.reduce((s, e) => s + e.count, 0))} 次失败</span></h3>
      ${hbars(a.dataset.errorCodes.slice(0, 8).map((e) => ({
        label: `${e.code} ${e.name}${e.retryable ? '（可重试）' : ''}`, value: e.count,
        text: `${fmtCompact(e.count)} · ${fmtPct(e.share, 0)}`, color: e.retryable ? 'var(--warn)' : 'var(--danger)',
      })))}
    </div>`;
}

function nextLabel(key) {
  const i = FUNNEL_STAGES.findIndex((s) => s.key === key);
  return FUNNEL_STAGES[i]?.label + ' → ' + (FUNNEL_STAGES[i + 1]?.label || '');
}

