import { lineChart, histogram } from '../components/charts.js';
import { fmtCompact, fmtPct, fmtValue } from '../lib/format.js';
import { statusOf } from '../lib/scoring.js';
import { METRIC_MAP } from '../data/metricDefinitions.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderBusiness({ state, active: a }) {
  const ag = a.dataset.agg;
  const daily = ag.quoteVolume / state.days;
  const conv = a.dataset.metrics.conversionRate?.series || [];
  const ordersSeries = conv.map((p) => ({ date: p.date, value: Math.round(p.value * daily) }));
  const nightsSeries = ordersSeries.map((p) => ({ date: p.date, value: Math.round(p.value * a.supplier.avgLos) }));

  const lead = [
    ['0-1 天（当日/次日入住）', 0.19], ['2-3 天', 0.21], ['4-7 天', 0.2],
    ['8-14 天', 0.16], ['15-30 天', 0.14], ['30 天以上', 0.1],
  ].map(([label, base]) => {
    const skew = Math.max(0.2, Math.min(3, a.supplier.avgLeadtime / 5));
    const w = label.startsWith('0-1') ? base / skew : label.startsWith('30') ? base * skew : base;
    return { label: label.split('（')[0], value: w };
  });
  const lsum = lead.reduce((s, x) => s + x.value, 0);
  const los = [['1 晚', 0.58], ['2 晚', 0.26], ['3 晚', 0.09], ['4-6 晚', 0.05], ['7 晚+', 0.02]]
    .map(([label, v]) => ({ label, value: v * (label === '1 晚' ? 1 / Math.max(0.6, a.supplier.avgLos / 1.6) : Math.max(0.6, a.supplier.avgLos / 1.6)) }));
  const ssum = los.reduce((s, x) => s + x.value, 0);

  const top = a.dataset.hotels.slice(0, 12).map((h) => `<tr>
    <td>${esc(h.name)}<span class="muted small"> ${esc(h.city)} · ${h.star}★</span></td>
    <td class="n">${fmtCompact(h.orders)}</td>
    <td class="n">${fmtCompact(Math.round(h.orders * a.supplier.avgLos))}</td>
    <td class="n">${fmtCompact(Math.round(h.orders * a.supplier.avgPrice))}</td>
    <td class="n">${fmtPct(h.shareOfQuotes, 1)}</td>
    <td class="n">${esc(fmtValue(METRIC_MAP.bookingFailureRate, h.bookingFailure))}</td></tr>`).join('');

  return `<div class="view-head"><h2>业务体量参考</h2>
      <p>E 维度占权 ${((a.model.dimWeights.E ?? 0.1) * 100).toFixed(0)}%，仅用于给技术结论补充体量背景</p>
      <span class="badge tone-info">对外版报告默认隐藏 GMV 与流量占比</span></div>

    <div class="kpi-row">
      ${[['询价请求量', fmtCompact(ag.quoteVolume)], ['下单量', fmtCompact(ag.orderVolume)],
        ['间夜量', fmtCompact(ag.roomNights)], ['GMV', '¥' + fmtCompact(ag.gmv)],
        ['询价→下单转化率', fmtPct(ag.conversionRate, 3)], ['单均产出 ARPO', '¥' + Math.round(ag.gmv / Math.max(1, ag.orderVolume))]]
        .map(([l, v]) => `<div class="kpi"><div class="k-label">${esc(l)}</div><div class="k-value">${esc(v)}</div></div>`).join('')}
    </div>

    <div class="grid g-2">
      <div class="card"><h3>订单与间夜趋势</h3>
        ${lineChart([{ name: '日订单量', color: '#0f766e', points: ordersSeries, fill: true },
        { name: '日间夜量', color: '#1d4ed8', points: nightsSeries, dashed: true }], { height: 190, yFmt: (v) => fmtCompact(v) })}
        <div class="small muted">订单量由「询价量 × 转化率」推导；转化率本身受有价率、价格优势与确认时效影响，可与技术看板互为解释。</div>
      </div>
      <div class="card"><h3>预订提前期 Leadtime<span class="hint">均值 ${a.supplier.avgLeadtime.toFixed(1)} 天</span></h3>
        ${histogram(lead.map((x) => ({ label: x.label, value: (x.value / lsum) * 100 })), { height: 160 })}
        <h3 style="margin-top:14px">平均连住 LOS<span class="hint">均值 ${a.supplier.avgLos.toFixed(2)} 天</span></h3>
        ${histogram(los.map((x) => ({ label: x.label, value: (x.value / ssum) * 100 })), { height: 160, color: '#1d4ed8' })}
      </div>
    </div>

    <div class="card"><h3>Top 产出酒店<span class="hint">含该酒店下单失败率，用于评估技术问题的商业影响面</span></h3>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th>酒店</th><th class="n">订单</th><th class="n">间夜</th><th class="n">GMV</th><th class="n">询价占比</th><th class="n">订单失败率</th></tr></thead>
      <tbody>${top}</tbody></table></div>
    </div>

    <div class="card tight"><h3>业务指标健康状态<span class="hint">仅 E 维度参与评分，其余为纯参考</span></h3>
      <div class="metrics-grid">${METRICS_E().map((m) => {
    const st = statusOf(m, ag[m.key]);
    return `<div class="metric-card tone-${st}" data-metric="${m.key}"><div class="m-name">${esc(m.name)}<span class="info-i">i</span></div>
      <div class="m-value">${esc(fmtValue(m, ag[m.key]))}</div>
      <div class="m-foot"><span>目标 ${esc(fmtValue(m, m.target))}</span><span>${st === 'good' ? '健康' : st === 'warn' ? '观察' : '需关注'}</span></div></div>`;
  }).join('')}</div></div>`;
}

function METRICS_E() {
  return ['conversionRate', 'activeHotelRate', 'refundRate', 'roomNightGrowth'].map((k) => METRIC_MAP[k]);
}
void fmtValue;
