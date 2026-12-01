import { DIMENSIONS, METRICS, METRIC_MAP } from '../data/metricDefinitions.js';
import { sparkline, lineChart, hbars } from '../components/charts.js';
import { fmtValue, fmtDelta, fmtCompact, fmtPct, toneColor } from '../lib/format.js';
import { statusOf } from '../lib/scoring.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderBoard({ state, active: a }) {
  const dims = DIMENSIONS;
  const dim = dims.find((d) => d.id === state.boardDim) || dims[0];
  const list = METRICS.filter((m) => m.dim === dim.id);
  const infoList = state.boardDim === 'E' ? METRICS.filter((m) => m.dim === 'E') : [];
  const focus = METRIC_MAP[state.trendMetric]?.dim === dim.id ? METRIC_MAP[state.trendMetric] : list[0];

  const cards = [...list, ...infoList].map((m) => {
    const val = a.dataset.agg[m.key];
    const st = m.scored === false ? 'info' : statusOf(m, val);
    const prev = a.previous?.agg?.[m.key];
    const chg = prev != null ? val - prev : null;
    const worse = chg != null && (m.direction === 'up' ? chg < 0 : chg > 0);
    const breach = m.scored !== false && (m.direction === 'up' ? val < m.warn : val > m.warn);
    const pct = m.scored === false ? null : Math.max(4, Math.min(100, (a.model.perMetric[m.key]?.score ?? 0)));
    return `<div class="metric-card tone-${st} ${breach ? 'alert' : ''}" data-metric="${m.key}" title="点击查看指标口径">
      <div class="m-name">${esc(m.name)}${m.redline != null ? ' <span class="small" style="color:var(--danger)">红线</span>' : ''}<span class="info-i">i</span></div>
      <div class="m-value">${esc(fmtValue(m, val))}</div>
      <div class="m-foot"><span class="${worse ? 'down' : chg != null ? 'up' : 'flat'}">${chg != null ? esc(fmtDelta(chg, m)) : '—'}</span>
        <span>目标 ${esc(fmtValue(m, m.target))}</span></div>
      ${sparkline(a.dataset.metrics[m.key]?.series || [], { color: toneColor(st), w: 190, h: 30 })}
      ${m.scored !== false ? `<div class="m-bar"><i style="width:${pct}%"></i></div>` : '<div class="small muted" style="margin-top:6px">体量参考项，不计入健康分</div>'}
    </div>`;
  }).join('');

  const fm = focus && focus.scored !== false ? focus : list[0];
  const series = a.dataset.metrics[fm?.key]?.series || [];
  const prevSeries = a.previous?.metrics?.[fm?.key]?.series || [];
  const markers = fm ? [
    { value: fm.target, label: `目标 ${fmtValue(fm, fm.target)}`, color: '#0f9d76' },
    { value: fm.warn, label: `警戒 ${fmtValue(fm, fm.warn)}`, color: '#cf8a05' },
    { value: fm.fail, label: `红线 ${fmtValue(fm, fm.fail)}`, color: '#cf3b31' },
  ] : [];

  const hotelCols = [
    ['priceAccuracy', 'priceAccuracyRate'], ['bookingFailure', 'bookingFailureRate'],
    ['cacheHit', 'cacheHitRate'], ['closeOut', 'closeOutRate'], ['roomMatch', 'roomTypeMatchRate'],
  ];
  const drill = a.dataset.hotels.slice(0, 14).map((h) => `<tr>
    <td>${esc(h.name)}<span class="muted small"> ${esc(h.city)} · ${h.star}★</span></td>
    <td class="n">${fmtPct(h.shareOfQuotes, 1)}</td><td class="n">${fmtCompact(h.orders)}</td>
    ${hotelCols.map(([k, mk]) => { const st = statusOf(METRIC_MAP[mk], h[k]); return `<td class="n tone-${st}" style="color:var(--tone)">${esc(fmtValue(METRIC_MAP[mk], h[k]))}</td>`; }).join('')}
  </tr>`).join('');

  return `<div class="view-head"><h2>技术指标看板</h2><p>技术指标合计占权 ${(DIMENSIONS.filter((d) => d.id !== 'E').reduce((s, d) => s + a.model.dimWeights[d.id], 0) * 100).toFixed(0)}%，业务体量单列参考</p></div>
    <div class="tabs">${dims.map((d) => `<button data-dim="${d.id}" class="${d.id === dim.id ? 'on' : ''}">${d.id} ${esc(d.name)}${d.id !== 'E' ? `<span class="num" style="opacity:.65;margin-left:6px">${a.model.perDim[d.id]?.toFixed(0) ?? '—'}</span>` : '<span class="num" style="opacity:.65;margin-left:6px">参考</span>'}</button>`).join('')}</div>

    <div class="card tight"><h3>${esc(dim.name)}<span class="hint">权重 ${((a.model.dimWeights[dim.id] ?? dim.weight) * 100).toFixed(0)}% · 点击任一指标查看口径与根因</span></h3>
      <div class="metrics-grid">${cards}</div></div>

    <div class="grid g-side">
      <div class="card"><h3>${esc(fm?.name || '')} 趋势
          <span class="actions"><select class="control" data-trend style="min-height:28px;padding:2px 24px 2px 8px">
            ${[...list, ...infoList].filter((m) => m.scored !== false).map((m) => `<option value="${m.key}" ${m.key === fm?.key ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
          </select></span></h3>
        ${lineChart([
          { name: '本期', color: dim.color, points: series, fill: true },
          ...(prevSeries.length ? [{ name: '对比期', color: '#94a3b8', points: prevSeries, dashed: true }] : []),
        ], { height: 250, yFmt: (v) => fmtValue(fm, v), markers: fm?.scored !== false ? markers : [], events: a.dataset.events.filter((e) => e.metric === fm?.key), showDots: series.length <= 31 })}
        <div class="small muted">口径：${esc(fm?.formula || '')}　数据源：${esc(fm?.source || '')}</div>
      </div>
      <div class="card"><h3>关联指标</h3>
        ${hbars(dimCorrelates(dim.id).map((k) => ({ label: METRIC_MAP[k].name, value: scorePct(a, k), text: fmtValue(METRIC_MAP[k], a.dataset.agg[k]), color: METRIC_MAP[k].dim === dim.id ? dim.color : '#64748b' })), { max: 100 })}
        <div class="small muted">条形长度为健康分（0–100），右侧为本期实际值。</div>
      </div>
    </div>

    <div class="card"><h3>酒店维度下钻<span class="hint">定位问题是否集中在少数酒店</span></h3>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th>酒店</th><th class="n">询价占比</th><th class="n">间夜</th>
        <th class="n">验价准确率</th><th class="n">订单失败率</th><th class="n">缓存命中率</th><th class="n">满房率</th><th class="n">房型匹配率</th></tr></thead>
        <tbody>${drill}</tbody></table></div>
      <div class="small muted" style="margin-top:8px">表格数据来自 ${esc(a.supplier.name)} 询价/订单明细聚合；接入内部 MCP 后由 <span class="mono">drilldown</span> 字段返回。</div>
    </div>`;
}

function dimCorrelates(dimId) {
  return METRICS.filter((m) => m.dim === dimId && m.scored !== false && m.weight >= 0.1).map((m) => m.key);
}
function scorePct(a, key) {
  return a.model.perMetric[key]?.score ?? 0;
}
void fmtCompact;
