import { gauge, radar, sparkline, lineChart, hbars } from '../components/charts.js';
import { buildScoreModel } from '../lib/scoring.js';
import { buildSupplierDataset } from '../data/mockProvider.js';
import { DIMENSIONS, METRIC_MAP } from '../data/metricDefinitions.js';
import { fmtValue, fmtDelta, fmtCompact, fmtPct, toneColor } from '../lib/format.js';
import { worstStage } from '../lib/funnel.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderOverview({ state, active: a, all }) {
  const m = a.model;
  const prevModel = a.previous ? (a.previous._model ||= buildScoreModel(a.previous.agg, m.dimWeights)) : null;

  const dimCards = DIMENSIONS.map((d) => {
    const score = m.perDim[d.id];
    const tone = score >= 85 ? 'good' : score >= 70 ? 'warn' : score >= 55 ? 'bad' : 'danger';
    const list = Object.entries(m.perMetric).filter(([k]) => METRIC_MAP[k].dim === d.id && m.perMetric[k].score != null);
    const worst = list.sort((x, y) => x[1].score - y[1].score)[0];
    const wm = worst && METRIC_MAP[worst[0]];
    const series = worst ? a.dataset.metrics[worst[0]]?.series : null;
    return `<div class="card tight dim-card tone-${tone}">
      <div class="row"><span class="dot"></span><span class="name">${d.id} ${esc(d.name)}</span><span class="score">${score == null ? '—' : score.toFixed(1)}</span></div>
      <div class="meta">权重 ${((m.dimWeights[d.id] ?? d.weight) * 100).toFixed(0)}% · ${list.length} 项指标</div>
      ${series ? sparkline(series, { color: toneColor(tone), w: 200, h: 32 }) : ''}
      ${wm ? `<div class="worst">最弱项 ${esc(wm.name)} <span class="num">${esc(fmtValue(wm, a.dataset.agg[wm.key]))}</span>（目标 ${esc(fmtValue(wm, wm.target))}）</div>` : ''}
      ${d.id !== 'E' ? `<button class="btn sm ghost" data-view="board" style="align-self:flex-start">下钻 ${d.id} 维度 →</button>` : ''}
    </div>`;
  }).join('');

  const redline = m.redlines.length ? `<div class="redline-flag">⚠ 红线触发：${m.redlines.map((r) => esc(r.label)).join('；')} —— 本期封顶 C 级</div>` : '';
  const stale = m.staleFlag ? `<div class="notice tone-bad" style="margin-top:8px">缓存命中率 ${fmtPct(a.dataset.agg.cacheHitRate, 1)} 虚高，验价准确率 ${fmtPct(a.dataset.agg.priceAccuracyRate, 1)} 同步下探，已扣 ${m.stalePenalty.toFixed(1)} 分。<button class="btn sm ghost" data-view="funnel">查看关联散点</button></div>` : '';

  const rows = a.issues.slice(0, 6).map((it) => {
    const mm = METRIC_MAP[it.metric];
    return `<tr data-metric="${it.metric}" style="cursor:pointer">
      <td><span class="badge tone-${it.severity === 'P0' ? 'danger' : it.severity === 'P1' ? 'bad' : it.severity === 'P2' ? 'warn' : 'info'}">${it.severity}</span></td>
      <td>${esc(it.metricName)}<div class="issue-meta">${esc((it.chain[3]?.label || '').replace('根因：', ''))}</div></td>
      <td class="n">${esc(fmtValue(mm, it.value))}</td>
      <td class="n">${it.change?.abs != null ? `<span class="${it.change.worse ? 'down' : 'up'}">${esc(fmtDelta(it.change.abs, mm))}</span>` : '—'}</td>
      <td class="n">${fmtCompact(it.impact)}</td>
      <td>${esc(it.status)}</td></tr>`;
  }).join('');

  const w = worstStage(a.funnel);
  const ag = a.dataset.agg;
  const kpis = [
    ['询价请求量', fmtCompact(ag.quoteVolume)], ['订单量', fmtCompact(ag.orderVolume)],
    ['间夜量', fmtCompact(ag.roomNights)], ['GMV', '¥' + fmtCompact(ag.gmv)],
    ['平均提前期 leadtime', ag.leadtimeAvg ? ag.leadtimeAvg.toFixed(1) + ' 天' : a.supplier.avgLeadtime.toFixed(1) + ' 天'],
    ['平均连住 LOS', (ag.losAvg || a.supplier.avgLos).toFixed(2) + ' 天'],
  ];

  const compareTable = all.length > 1 ? `<div class="card"><h3>所选供应商横向对比<span class="hint">点击行切换分析对象</span></h3>
    <div class="tbl-scroll"><table class="tbl"><thead><tr><th>供应商</th><th>接入</th><th class="n">健康分</th><th>等级</th>
      ${DIMENSIONS.map((d) => `<th class="n">${d.id}</th>`).join('')}<th class="n">P0</th><th class="n">问题数</th><th class="n">订单量</th></tr></thead>
      <tbody>${all.slice().sort((x, y) => y.model.composite - x.model.composite).map((r) => `<tr data-sup-tab="${r.id}" style="cursor:pointer">
        <td>${esc(r.supplier.name)}</td><td class="small muted">${esc(r.supplier.connect)}</td>
        <td class="n"><b>${r.model.composite.toFixed(1)}</b></td>
        <td><span class="badge tone-${r.model.grade.tone === 'good' ? 'good' : r.model.grade.tone === 'warn' ? 'warn' : 'danger'}">${r.model.grade.g}</span></td>
        ${DIMENSIONS.map((d) => `<td class="n">${r.model.perDim[d.id]?.toFixed(0) ?? '—'}</td>`).join('')}
        <td class="n">${r.issues.filter((i) => i.severity === 'P0').length}</td><td class="n">${r.issues.length}</td>
        <td class="n">${fmtCompact(r.dataset.agg.orderVolume)}</td></tr>`).join('')}</tbody></table></div></div>` : '';

  return `<div class="view-head"><h2>体检总览</h2>
      <p>${esc(a.supplier.name)}（${a.id}）· 近 ${state.days} 天 · ${esc(a.supplier.connect)} · ${a.supplier.onlineHotels.toLocaleString('zh-CN')} 家在线酒店</p>
      <span class="badge tone-${a.confidence.level === 'high' ? 'good' : a.confidence.level === 'mid' ? 'warn' : 'danger'}">${esc(a.confidence.note)}</span>
      <div class="row spacer"><button class="btn" data-view="board">指标看板</button><button class="btn" data-view="diagnosis">问题诊断</button><button class="btn primary" data-export="full">导出 PDF</button></div></div>

    <div class="grid g-hero">
      <div class="card score-hero ${m.capped ? 'capped' : ''}">
        <h3 style="justify-content:center">综合健康分</h3>
        ${gauge(m.composite, { sub: '综合健康分' })}
        <div class="grade-line"><span class="badge tone-${m.grade.tone === 'good' ? 'good' : m.grade.tone === 'warn' ? 'warn' : 'danger'}">${m.grade.g} · ${m.grade.label}</span>
          ${prevModel ? `<span class="small ${m.composite >= prevModel.composite ? 'up' : 'down'}">对比期 ${prevModel.composite.toFixed(1)}（${m.composite >= prevModel.composite ? '↑' : '↓'}${Math.abs(m.composite - prevModel.composite).toFixed(1)}）</span>` : ''}</div>
        ${redline}${stale}
      </div>
      <div class="card"><h3>五维雷达<span class="hint">虚线=对比期</span></h3>
        ${radar(DIMENSIONS.map((dd) => ({ label: dd.id, value: m.perDim[dd.id] ?? 0, color: dd.color })),
          { baseline: prevModel ? DIMENSIONS.map((dd) => prevModel.perDim[dd.id] ?? 0) : null })}
        <div class="legend">${DIMENSIONS.map((dd) => `<span><i style="background:${dd.color}"></i>${dd.id} ${esc(dd.name)}</span>`).join('')}</div>
      </div>
      <div class="card"><h3>本期核心结论<span class="hint">自动生成</span><span class="actions"><button class="btn sm ghost" data-view="diagnosis">进入诊断 →</button></span></h3>
        <ul class="summary-list">${a.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      </div>
    </div>

    <div class="grid g-4" style="grid-template-columns:repeat(5,minmax(0,1fr))">${dimCards}</div>

    <div class="grid g-2">
      <div class="card tight tone-${w.passRate >= 0.6 ? 'warn' : 'danger'}">
        <h3>链路最薄弱环节<span class="hint">通过率 ${fmtPct(w.passRate, 1)}</span><span class="actions"><button class="btn sm ghost" data-view="funnel">完整漏斗 →</button></span></h3>
        <div class="small muted mb">阶段：${esc(w.label)} → ${esc(w.key === 'priced' ? '命中缓存' : '下一步')}</div>
        ${hbars(w.reasons.map((r) => ({ label: r.label, value: r.count, text: fmtCompact(r.count), color: 'var(--tone)' })))}
      </div>
      <div class="card"><h3>Top 技术问题<span class="hint">严重级 × 影响面</span><span class="actions"><button class="btn sm ghost" data-view="diagnosis">全部 ${a.issues.length} 项 →</button></span></h3>
        <div class="tbl-scroll"><table class="tbl"><thead><tr><th>等级</th><th>指标 / 主因</th><th class="n">本期</th><th class="n">环比</th><th class="n">影响面</th><th>状态</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="empty">本期未检出技术问题，资源状态健康</td></tr>'}</tbody></table></div>
      </div>
    </div>

    <div class="kpi-row">${kpis.map(([l, v]) => `<div class="kpi"><div class="k-label">${esc(l)}</div><div class="k-value">${esc(v)}</div><div class="k-delta muted small">体量参考 · 不计入主叙事</div></div>`).join('')}</div>

    ${compareTable}

    <div class="card tight"><h3>综合健康分回溯<span class="hint">按滚动 ${state.days} 天窗口向前 6 期</span></h3>${scoreHistory(a, state)}</div>`;
}

function scoreHistory(a, state) {
  const points = [];
  for (let k = 5; k >= 0; k--) {
    const ds = k === 0 ? a.dataset : buildSupplierDataset(a.id, state.days, state.days * k);
    const model = k === 0 ? a.model : buildScoreModel(ds.agg, a.model.dimWeights);
    const d = new Date(); d.setDate(d.getDate() - state.days * k);
    points.push({ date: d.toISOString().slice(0, 10), value: model.composite });
  }
  return lineChart([{ name: '综合健康分', color: 'var(--site-accent)', fill: true, points }], {
    height: 150, yFmt: (v) => v.toFixed(0), showDots: true,
    markers: [{ value: 85, label: 'A 级线', color: '#0f9d76' }, { value: 72, label: 'B 级线', color: '#cf8a05' }, { value: 58, label: 'C 级线', color: '#cf3b31' }],
  });
}
void fmtValue;
