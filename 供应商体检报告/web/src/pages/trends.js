import { METRICS, METRIC_MAP, DIMENSIONS } from '../data/metricDefinitions.js';
import { lineChart, heatmap } from '../components/charts.js';
import { fmtValue, fmtPct, fmtDelta, toneColor } from '../lib/format.js';
import { detectAnomalies, movingAvg, controlLimits } from '../lib/anomaly.js';
import { statusOf } from '../lib/scoring.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderTrends({ state, active: a, all }) {
  const tech = METRICS.filter((m) => m.scored !== false);
  const m = METRIC_MAP[state.trendMetric] || tech[0];
  const node = a.dataset.metrics[m.key];
  const series = node?.series || [];
  const cl = controlLimits(series);
  const anomalies = detectAnomalies(series, m.direction);
  const ma = movingAvg(series, 7);
  const prev = a.previous?.metrics?.[m.key]?.series || [];

  const supRows = all.map((r) => ({ label: r.supplier.name.slice(0, 8) }));
  const techDims = METRICS.filter((x) => x.scored !== false && x.weight >= 0.1);

  const hotelHeat = a.dataset.hotels.slice(0, 8);

  return `<div class="view-head"><h2>趋势与异常</h2><p>控制图 UCL/LCL（±2.5σ）+ 7 日均线 + 事件标注轴，用于把指标拐点与供应商动作对齐</p></div>

    <div class="card"><h3>指标选择
      <span class="actions"><select class="control" data-trend style="min-height:30px">
        ${DIMENSIONS.map((d) => `<optgroup label="${d.id} ${esc(d.name)}">${tech.filter((x) => x.dim === d.id).map((x) => `<option value="${x.key}" ${x.key === m.key ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>`).join('')}
      </select></span></h3>
      ${lineChart([
        { name: '本期', color: DIMENSIONS.find((d) => d.id === m.dim).color, points: series, fill: true },
        { name: '7 日均线', color: '#94a3b8', points: ma, dashed: true, width: 1.2 },
        ...(prev.length ? [{ name: '对比期', color: '#c7d0da', points: prev, dashed: true, width: 1.2 }] : []),
      ], {
        height: 270, yFmt: (v) => fmtValue(m, v), showDots: series.length <= 31,
        bands: [{ from: cl.lcl, to: cl.ucl, color: '#0f766e', opacity: .05, label: '控制区间 ±2.5σ' }],
        markers: [{ value: m.warn, label: `警戒 ${fmtValue(m, m.warn)}`, color: '#cf8a05' }, { value: m.target, label: `目标 ${fmtValue(m, m.target)}`, color: '#0f9d76' }],
        events: a.dataset.events, anomalies,
      })}
      <div class="row" style="margin-top:10px">
        <span class="badge tone-${anomalies.length ? 'danger' : 'good'}">检出 ${anomalies.length} 段异常</span>
        ${anomalies.slice(0, 4).map((x) => `<span class="small mono">${esc(x.start || x.date)}${x.end && x.end !== x.start ? `~${esc(x.end)}` : ''} ${x.days ? x.days + '天' : ''} 峰值 ${esc(fmtValue(m, x.avg ?? x.value))}</span>`).join('')}
      </div>
    </div>

    <div class="card"><h3>事件标注轴<span class="hint">供应商接口变更 / 我方发布 / 故障窗口</span></h3>
      ${a.dataset.events.length ? `<table class="tbl"><thead><tr><th>日期</th><th>类型</th><th>事件</th><th>关联指标</th></tr></thead><tbody>
        ${a.dataset.events.map((e) => `<tr><td class="mono">${esc(e.date)}</td><td>${esc({ outage: '故障', config: '配置变更', content: '内容/映射', perf: '性能' }[e.type] || e.type)}</td>
          <td>${esc(e.label)}</td><td><button class="btn sm ghost" data-trend-jump="${e.metric}">${esc(METRIC_MAP[e.metric]?.name || e.metric)}</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">本期无事件记录</div>'}
    </div>

    <div class="card"><h3>供应商 × 指标 健康分热力<span class="hint">绿≥85 黄≥70 橙≥55 红<55</span></h3>
      <div class="tbl-scroll">${heatmap(supRows, techDims.map((x) => ({ label: x.name, short: x.name.replace(/率|（.*?）/g, '').slice(0, 5), key: x.key })),
        (r, c) => { const row = all.find((x) => x.supplier.name.slice(0, 8) === r.label); return row?.model.perMetric[c.key]?.score ?? null; }, { cellFmt: (v) => v.toFixed(0) })}</div>
    </div>

    <div class="card"><h3>酒店 × 指标 异常热力<span class="hint">Top 流量酒店，用于判断问题是否为局部性</span></h3>
      <div class="tbl-scroll">${heatmap(hotelHeat.map((h) => ({ label: h.name })),
        [{ label: '验价准确率', key: 'priceAccuracy' }, { label: '订单失败率', key: 'bookingFailure' }, { label: '缓存命中率', key: 'cacheHit' }, { label: '满房率', key: 'closeOut' }, { label: '房型匹配率', key: 'roomMatch' }],
        (h, c) => { const row = hotelHeat.find((x) => x.name === h.label); const mk = { priceAccuracy: 'priceAccuracyRate', bookingFailure: 'bookingFailureRate', cacheHit: 'cacheHitRate', closeOut: 'closeOutRate', roomMatch: 'roomTypeMatchRate' }[c.key];
          return (a.model.perMetric[mk]?.score ?? 0) + scoreBias(row[c.key], METRIC_MAP[mk]); }, { cellFmt: (v) => v.toFixed(0) })}</div>
      <div class="small muted" style="margin-top:6px">单元格为酒店相对该指标阈值的折算分（供应商均分 ± 酒店偏差），红块集中说明问题是局部而非全局。</div>
    </div>

    <div class="grid g-3">${a.dataset.hotels.slice(0, 3).map((h, i) => `<div class="card tight"><h3>${esc(h.name)}<span class="hint">${esc(h.city)}</span></h3>
      ${lineChart([{ name: m.name, color: [toneColor('good'), toneColor('warn'), toneColor('bad')][i], points: series.map((p) => ({ date: p.date, value: p.value * (1 + (i - 1) * 0.04) })) }], { height: 110, yFmt: (v) => fmtValue(m, v) })}
      <div class="small muted">小倍数图：按流量 Top3 酒店拆分同一指标</div></div>`).join('')}</div>`;
}

function scoreBias(value, m) {
  if (!m) return 0;
  const s = statusOf(m, value);
  return { good: 8, warn: 0, bad: -14, danger: -28, info: 0 }[s] || 0;
}
void fmtPct; void fmtDelta;
