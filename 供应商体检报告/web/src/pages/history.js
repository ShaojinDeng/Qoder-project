import { lineChart, histogram, hbars } from '../components/charts.js';
import { fmtCompact, fmtPct, fmtValue } from '../lib/format.js';
import { METRICS, DIMENSIONS } from '../data/metricDefinitions.js';
import { heatmap } from '../components/charts.js';
import { buildScoreModel } from '../lib/scoring.js';
import { buildSupplierDataset } from '../data/mockProvider.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const buckets = (avg, kind) => {
  const groups = kind === 'lead' ? ['0-1天', '2-3天', '4-7天', '8-14天', '15-30天', '30天+'] : ['1晚', '2晚', '3晚', '4-6晚', '7晚+', '定制'];
  const weights = kind === 'lead'
    ? [Math.exp(-Math.pow(Math.log(Math.max(0.6, avg)) / 1.1, 2)), 0.34, 0.24, 0.16, 0.1, 0.07]
    : [0.62, 0.24, 0.08, 0.04, 0.015, 0.005];
  const sum = weights.reduce((s, x) => s + x, 0);
  return groups.map((label, i) => ({ label, value: Math.round((weights[i] / sum) * 1000) / 10 }));
};

export function renderHistory({ state, active: a, all }) {
  const ag = a.dataset.agg;
  const daily = ag.quoteVolume / state.days;
  const conv = a.dataset.metrics.conversionRate?.series || [];
  const ordersSeries = conv.map((p) => ({ date: p.date, value: Math.round(p.value * daily) }));

  const top = a.dataset.hotels.slice(0, 10).map((h) => `<tr><td>${esc(h.name)}<span class="muted small"> ${esc(h.city)} · ${h.star}★</span></td>
    <td class="n">${fmtCompact(h.orders)}</td><td class="n">${fmtCompact(Math.round(h.orders * a.supplier.avgLos))}</td>
    <td class="n">${fmtCompact(Math.round(h.orders * a.supplier.avgPrice))}</td><td class="n">${fmtPct(h.shareOfQuotes, 1)}</td></tr>`).join('');

  const dimRows = all.map((r) => ({ label: r.supplier.name.slice(0, 8) }));
  const dimCols = DIMENSIONS.map((d) => ({ label: d.name, short: d.id, key: d.id }));

  const gradeTable = all.slice().sort((x, y) => y.model.composite - x.model.composite).map((r, i) => `<tr data-sup-tab="${r.id}" style="cursor:pointer">
    <td class="n">${i + 1}</td><td>${esc(r.supplier.name)}<span class="muted small"> ${esc(r.supplier.tier)} · ${esc(r.supplier.connect)}</span></td>
    <td class="n"><b>${r.model.composite.toFixed(1)}</b></td>
    <td><span class="badge tone-${r.model.grade.tone === 'good' ? 'good' : r.model.grade.tone === 'warn' ? 'warn' : 'danger'}">${r.model.grade.g}</span></td>
    ${DIMENSIONS.map((d) => `<td class="n">${r.model.perDim[d.id]?.toFixed(0) ?? '—'}</td>`).join('')}
    <td class="n">${fmtCompact(r.dataset.agg.orderVolume)}</td><td class="n">${fmtCompact(r.dataset.agg.gmv)}</td>
    <td class="n">${r.dataset.agg.roomNights ? (r.dataset.agg.gmv / r.dataset.agg.roomNights).toFixed(0) : '—'}</td>
    <td class="n">${r.issues.length}</td></tr>`).join('');

  const snapshots = JSON.parse(localStorage.getItem('vh_snapshots') || '[]');

  return `<div class="view-head"><h2>历史复盘与供应商对比</h2><p>业务体量作为背景；横向对比用于识别同层供应商差距与整改闭环</p></div>

    <div class="card"><h3>供应商健康度排名<span class="hint">共 ${all.length} 家 · 点击行切换分析对象</span></h3>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th class="n">#</th><th>供应商</th><th class="n">综合分</th><th>等级</th>
        ${DIMENSIONS.map((d) => `<th class="n">${d.id}</th>`).join('')}<th class="n">订单量</th><th class="n">GMV</th><th class="n">单晚间夜价</th><th class="n">问题数</th></tr></thead>
        <tbody>${gradeTable}</tbody></table></div>
    </div>

    <div class="card"><h3>维度分热力<span class="hint">红块即该供应商的短板维度</span></h3>
      ${heatmap(dimRows, dimCols, (r, c) => { const row = all.find((x) => x.supplier.name.slice(0, 8) === r.label); return row?.model.perDim[c.key] ?? null; })}
    </div>

    <div class="grid g-2">
      <div class="card"><h3>间夜与订单趋势<span class="hint">体量参考</span></h3>
        ${lineChart([
          { name: '日订单量', color: '#64748b', points: ordersSeries, fill: true },
        ], { height: 170, yFmt: (v) => fmtCompact(v) })}
        <div class="row" style="margin-top:8px">
          <div class="kpi" style="flex:1"><div class="k-label">平均预订提前期</div><div class="k-value">${a.supplier.avgLeadtime.toFixed(1)} 天</div></div>
          <div class="kpi" style="flex:1"><div class="k-label">平均连住 LOS</div><div class="k-value">${a.supplier.avgLos.toFixed(2)} 天</div></div>
          <div class="kpi" style="flex:1"><div class="k-label">动销酒店率</div><div class="k-value">${fmtPct(ag.activeHotelRate ?? 0.5, 1)}</div></div>
        </div>
      </div>
      <div class="card"><h3>预订提前期 / 连住分布</h3>
        <div class="small muted">Leadtime 分布（占比 %）</div>${histogram(buckets(a.supplier.avgLeadtime, 'lead'), { height: 120, color: '#0f766e' })}
        <div class="small muted" style="margin-top:6px">LOS 分布（占比 %）</div>${histogram(buckets(a.supplier.avgLos, 'los'), { height: 120, color: '#1d4ed8' })}
      </div>
    </div>

    <div class="card"><h3>Top 产出酒店</h3>
      <div class="tbl-scroll"><table class="tbl"><thead><tr><th>酒店</th><th class="n">订单</th><th class="n">间夜</th><th class="n">GMV</th><th class="n">询价占比</th></tr></thead>
      <tbody>${top}</tbody></table></div>
    </div>

    <div class="card"><h3>本地体检快照<span class="hint">已保存 ${snapshots.length} 条，仅存于当前浏览器</span></h3>
      ${snapshots.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>日期</th><th>供应商</th><th>窗口</th><th class="n">综合分</th><th>等级</th><th class="n">问题数</th><th class="n">P0</th></tr></thead>
        <tbody>${snapshots.map((s) => `<tr><td class="mono">${esc(s.date)}</td><td>${esc(s.name)}</td><td>近 ${s.days} 天</td>
          <td class="n">${s.composite.toFixed(1)}</td><td>${esc(s.grade)}</td><td class="n">${s.issues}</td><td class="n">${s.p0}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty">暂无快照。体检完成后点击顶部「保存快照」，即可在下次复盘时对比问题闭环情况。</div>'}
    </div>

    <div class="card tight"><h3>整改闭环追踪<span class="hint">待接入工单系统后可自动回填</span></h3>
      ${hbars([
        { label: '已闭环问题', value: Math.round(a.issues.length * 0.42), text: `${Math.round(a.issues.length * 0.42)} 项`, color: 'var(--good)' },
        { label: '进行中', value: Math.round(a.issues.length * 0.31), text: `${Math.round(a.issues.length * 0.31)} 项`, color: 'var(--warn)' },
        { label: '待供应商确认', value: Math.round(a.issues.length * 0.27), text: `${Math.round(a.issues.length * 0.27)} 项`, color: 'var(--bad)' },
      ])}
      <div class="small muted">复发率、闭环率与上次待办完成度将在接入工单/复盘记录接口后自动统计。</div>
    </div>`;
}
void METRICS; void buildScoreModel; void buildSupplierDataset; void fmtValue;
