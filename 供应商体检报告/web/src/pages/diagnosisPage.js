import { METRIC_MAP } from '../data/metricDefinitions.js';
import { fmtValue, fmtCompact, fmtPct, fmtDelta } from '../lib/format.js';
import { lineChart } from '../components/charts.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sevTone = (s) => ({ P0: 'danger', P1: 'bad', P2: 'warn', P3: 'info' }[s]);

export function renderDiagnosis({ state, active: a }) {
  const filters = ['all', 'P0', 'P1', 'P2', 'P3'];
  const issues = state.issueFilter === 'all' ? a.issues : a.issues.filter((i) => i.severity === state.issueFilter);

  const cards = issues.map((it) => {
    const m = METRIC_MAP[it.metric];
    const series = a.dataset.metrics[it.metric]?.series || [];
    const on = state.todo.includes(it.id);
    return `<div class="issue tone-${sevTone(it.severity)}">
      <div class="issue-head">
        <span class="badge tone-${sevTone(it.severity)}">${it.severity}</span>
        <b>${esc(it.metricName)}</b>
        <span class="badge tone-info">${esc(it.dim)} ${esc(it.dimName)}</span>
        <span class="issue-meta">本期 <span class="num">${esc(fmtValue(m, it.value))}</span> / 目标 ${esc(fmtValue(m, it.target))}
          ${it.change?.abs != null ? `· 环比 <span class="${it.change.worse ? 'down' : 'up'}">${esc(fmtDelta(it.change.abs, m))}</span>` : ''}
          ${it.streak >= 3 ? `· 连续 ${it.streak} 天越界` : ''}</span>
        <span class="spacer issue-meta">影响 ${fmtCompact(it.impact)} ${esc(it.impactUnit)}${it.window ? ` · 异常窗口 ${esc(it.window.start)}~${esc(it.window.end)}` : ''}</span>
      </div>
      <div class="grid g-2" style="margin-top:10px">
        <div>
          <div class="section-title">根因链路</div>
          <ul class="tree">${it.chain.map((c) => `<li class="${c.root ? 'root' : ''}">${esc(c.label)}</li>`).join('')}</ul>
          <div style="margin-top:8px">${lineChart([{ name: m.name, color: 'var(--tone)', points: series }], { height: 96, yFmt: (v) => fmtValue(m, v) })}</div>
        </div>
        <div>
          <div class="section-title">优化建议</div>
          <div class="rec-cols" style="grid-template-columns:1fr;gap:8px">
            ${[['供应商技术侧', it.rec.supplier], ['我方技术侧', it.rec.ours], ['我方商务侧', it.rec.biz]].filter(([, arr]) => arr && !(arr.length === 1 && arr[0] === '无')).map(([t, arr]) => `
              <div><div class="small" style="font-weight:650">${t}</div><ul class="rp-list">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('')}
          </div>
          <label class="opt small" style="margin-top:8px"><input type="checkbox" data-todo="${it.id}" ${on ? 'checked' : ''}/> 加入本期复盘待办</label>
        </div>
      </div>
    </div>`;
  }).join('');

  const todos = a.issues.filter((i) => state.todo.includes(i.id));
  const todoTable = todos.length ? `<div class="tbl-scroll"><table class="tbl"><thead><tr><th>整改项</th><th>归属</th><th class="n">影响面</th><th>负责人</th><th>建议截止</th><th>状态</th></tr></thead>
    <tbody>${todos.flatMap((i) => [
      ['供应商技术侧', i.rec.supplier?.[0]], ['我方技术侧', i.rec.ours?.[0]], ['我方商务侧', i.rec.biz?.[0]],
    ].filter(([, t]) => t && t !== '无').map(([own, t]) => `<tr><td>${esc(t)}</td><td>${esc(own)}</td><td class="n">${fmtCompact(i.impact)}</td>
      <td class="muted">待指派</td><td class="mono">${dueDate(i.severity)}</td><td>${esc(i.status)}</td></tr>`)).join('')}</tbody></table></div>`
    : '<div class="empty">尚未勾选待办项。在上方问题卡片勾选「加入本期复盘待办」即可生成给供应商的整改清单。</div>';

  const counts = ['P0', 'P1', 'P2', 'P3'].map((s) => [s, a.issues.filter((i) => i.severity === s).length]);

  return `<div class="view-head"><h2>问题诊断与优化建议</h2>
      <p>共 ${a.issues.length} 项：${counts.map(([s, n]) => `${s} ${n}`).join(' · ')}　按 严重级 × 影响面 排序</p></div>

    <div class="row no-print">${filters.map((f) => `<button class="chip ${state.issueFilter === f ? 'on' : ''}" data-issue-filter="${f}">${f === 'all' ? `全部 ${a.issues.length}` : `${f} ${a.issues.filter((i) => i.severity === f).length}`}</button>`).join('')}
      <span class="spacer small muted">规则：指标越过警戒线 / 连续 ≥3 天越界 / 控制图 ±2.2σ 突变，任一命中即生成问题</span></div>

    ${a.model.capped ? `<div class="notice tone-danger">红线项已触发（${a.model.redlines.map((r) => esc(r.label)).join('；')}），本期复盘需给出书面整改承诺。</div>` : ''}
    ${a.model.staleFlag ? `<div class="notice tone-bad">附加发现：缓存命中率 ${fmtPct(a.dataset.agg.cacheHitRate, 1)} 虚高，验价准确率被拖累至 ${fmtPct(a.dataset.agg.priceAccuracyRate, 1)}，属于「性能换准确性」型隐患。</div>` : ''}

    ${cards || '<div class="empty">该等级下无问题</div>'}

    <div class="card"><h3>复盘待办清单<span class="hint">${todos.length} 项</span><span class="actions"><button class="btn sm" data-export="lite">导出精简版（给供应商对接人）</button><button class="btn sm primary" data-export="full">导出完整版 PDF</button></span></h3>
      ${todoTable}</div>`;
}

function dueDate(sev) {
  const d = new Date();
  d.setDate(d.getDate() + ({ P0: 3, P1: 7, P2: 14, P3: 30 }[sev] || 14));
  return d.toISOString().slice(0, 10);
}
void fmtCompact;
