import { SUPPLIERS } from './data/suppliers.js';
import { METRICS, METRIC_MAP, DIMENSIONS } from './data/metricDefinitions.js';
import { queryMetrics } from './services/metricsProvider.js';
import { buildScoreModel, confidence } from './lib/scoring.js';
import { buildIssues, buildSummary } from './lib/diagnosis.js';
import { buildFunnel } from './lib/funnel.js';
import { fmtValue, fmtCompact } from './lib/format.js';
import { renderOverview } from './pages/overview.js';
import { renderFunnelPage } from './pages/funnelPage.js';
import { renderBoard } from './pages/board.js';
import { renderTrends } from './pages/trends.js';
import { renderDiagnosis } from './pages/diagnosisPage.js';
import { renderBusiness } from './pages/business.js';
import { renderHistory } from './pages/history.js';
import { renderReport } from './print/report.js';

export const VIEWS = [
  { id: 'overview', name: '体检总览' },
  { id: 'funnel', name: '技术链路漏斗' },
  { id: 'board', name: '技术指标看板' },
  { id: 'trends', name: '趋势与异常' },
  { id: 'diagnosis', name: '问题诊断与建议' },
  { id: 'business', name: '业务体量参考' },
  { id: 'history', name: '历史复盘与对比' },
  { id: 'report', name: 'PDF 报告预览' },
];

const DEFAULT_WEIGHTS = Object.fromEntries(DIMENSIONS.map((d) => [d.id, d.weight]));

export const state = {
  supplierIds: ['SUP1024'],
  activeId: 'SUP1024',
  days: 30,
  compare: 'mom',
  env: 'prod',
  template: '默认技术权重',
  weights: { ...DEFAULT_WEIGHTS },
  view: 'overview',
  boardDim: 'A',
  trendMetric: 'priceAccuracyRate',
  issueFilter: 'all',
  exportMode: 'full',
  external: false,
  loading: false,
  results: [],
  todo: JSON.parse(localStorage.getItem('vh_todo') || '[]'),
  openMetric: null,
};

const els = {
  topbar: document.getElementById('topbar'),
  nav: document.getElementById('nav'),
  view: document.getElementById('view'),
  report: document.getElementById('report-root'),
  drawer: document.getElementById('drawer'),
  panel: document.getElementById('drawer-panel'),
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function run() {
  state.loading = true;
  renderTopbar();
  const { datasets } = await queryMetrics({ supplierIds: state.supplierIds, days: state.days, compareMode: state.compare });
  state.results = datasets.map((d) => {
    if (!d.current) return null;
    const model = buildScoreModel(d.current.agg, state.weights);
    const issues = buildIssues({ ...d.current, previous: d.previous });
    return {
      id: d.supplier.id, supplier: d.supplier, dataset: d.current, previous: d.previous,
      model, issues, summary: buildSummary({ ...d.current, previous: d.previous }, model, issues),
      funnel: buildFunnel(d.current.agg, d.current.agg.quoteVolume),
      prevFunnel: d.previous ? buildFunnel(d.previous.agg, d.previous.agg.quoteVolume) : null,
      confidence: confidence(d.current.agg, state.days),
    };
  }).filter(Boolean);
  if (!state.results.find((r) => r.id === state.activeId)) state.activeId = state.results[0]?.id;
  state.loading = false;
  render();
}

export const active = () => state.results.find((r) => r.id === state.activeId) || state.results[0];
export const ctx = () => ({ state, all: state.results, active: active() });

/* ---------------- topbar ---------------- */
function renderTopbar() {
  const tiers = ['核心', '腰部', '长尾'];
  els.topbar.innerHTML = `<div class="topbar-inner">
    <div class="brand">
      <div class="brand-mark">VH</div>
      <div><h1>酒店供应商技术体检台</h1><p>价格 · 缓存 · 交易 · 稳定性 链路健康度与复盘导出</p></div>
    </div>
    <div class="query">
      <div class="field"><label>供应商账号</label>
        <div class="multi" id="multi">
          <button class="control multi-summary" type="button">
            <span>${esc(summaryLabel())}</span><span class="muted small">▾</span>
          </button>
          <div class="multi-panel">
            <div class="chip-row">${tiers.map((t) => `<button class="chip" data-tier="${t}">${t}</button>`).join('')}
              <button class="chip" data-all="1">全选</button><button class="chip" data-all="0">清空</button></div>
            ${tiers.map((t) => `<div class="multi-group">${t}供应商</div>${SUPPLIERS.filter((s) => s.tier === t).map((s) => `
              <label class="opt"><input type="checkbox" data-sup="${s.id}" ${state.supplierIds.includes(s.id) ? 'checked' : ''}/>
              <span>${esc(s.name)}</span><small>${s.id}</small></label>`).join('')}`).join('')}
          </div>
        </div>
      </div>
      <div class="field"><label>时间窗口</label>
        <select class="control" data-k="days">${[7, 30, 60, 90].map((d) => `<option value="${d}" ${state.days === d ? 'selected' : ''}>近 ${d} 天</option>`).join('')}</select></div>
      <div class="field"><label>对比基准</label>
        <select class="control" data-k="compare">
          <option value="mom" ${state.compare === 'mom' ? 'selected' : ''}>环比上一周期</option>
          <option value="yoy" ${state.compare === 'yoy' ? 'selected' : ''}>同比去年同期</option>
          <option value="none" ${state.compare === 'none' ? 'selected' : ''}>不对比</option>
        </select></div>
      <div class="field"><label>接入方式</label>
        <select class="control" data-k="env">
          <option value="prod" ${state.env === 'prod' ? 'selected' : ''}>生产环境</option>
          <option value="sandbox" ${state.env === 'sandbox' ? 'selected' : ''}>沙箱环境</option>
        </select></div>
      <div class="field"><label>评分模板</label>
        <select class="control" data-k="template">
          ${['默认技术权重', '技术链路优先（B↑）', '履约质量优先（C↑）'].map((t) => `<option ${state.template === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select></div>
      <button class="btn" data-act="weights">权重</button>
      <button class="btn primary" data-act="run">开始体检</button>
      <button class="btn" data-act="pdf">导出 PDF</button>
      <button class="btn ghost" data-act="snapshot">保存快照</button>
    </div>
  </div>`;
  bindTopbar();
}

function summaryLabel() {
  if (!state.supplierIds.length) return '请选择供应商';
  if (state.supplierIds.length === 1) return SUPPLIERS.find((s) => s.id === state.supplierIds[0])?.name || state.supplierIds[0];
  return `${state.supplierIds.length} 家供应商（对比模式）`;
}

function bindTopbar() {
  const multi = document.getElementById('multi');
  multi.querySelector('.multi-summary').onclick = (e) => { e.stopPropagation(); multi.classList.toggle('open'); };
  document.addEventListener('click', (e) => { if (!multi.contains(e.target)) multi.classList.remove('open'); }, { once: true });
  multi.querySelectorAll('[data-sup]').forEach((el) => { el.onchange = () => {
    const id = el.dataset.sup;
    state.supplierIds = el.checked ? [...new Set([...state.supplierIds, id])] : state.supplierIds.filter((x) => x !== id);
    if (!state.supplierIds.length) state.supplierIds = [id];
    state.activeId = state.supplierIds[0]; run();
  }; });
  multi.querySelectorAll('[data-tier]').forEach((el) => { el.onclick = () => {
    const ids = SUPPLIERS.filter((s) => s.tier === el.dataset.tier).map((s) => s.id);
    state.supplierIds = ids; state.activeId = ids[0]; run();
  }; });
  multi.querySelectorAll('[data-all]').forEach((el) => { el.onclick = () => {
    state.supplierIds = el.dataset.all === '1' ? SUPPLIERS.map((s) => s.id) : ['SUP1024'];
    state.activeId = state.supplierIds[0]; run();
  }; });
  els.topbar.querySelectorAll('[data-k]').forEach((el) => { el.onchange = () => {
    const k = el.dataset.k;
    state[k] = k === 'days' ? Number(el.value) : el.value;
    if (k === 'template') applyTemplate();
    run();
  }; });
  els.topbar.querySelector('[data-act=run]').onclick = run;
  els.topbar.querySelector('[data-act=pdf]').onclick = exportPdf;
  els.topbar.querySelector('[data-act=snapshot]').onclick = snapshot;
  els.topbar.querySelector('[data-act=weights]').onclick = openWeights;
}

function applyTemplate() {
  const t = state.template;
  state.weights = t.includes('B↑') ? { A: 0.28, B: 0.28, C: 0.22, D: 0.14, E: 0.08 }
    : t.includes('C↑') ? { A: 0.24, B: 0.16, C: 0.38, D: 0.14, E: 0.08 }
      : { ...DEFAULT_WEIGHTS };
}

function openWeights() {
  els.panel.innerHTML = `<div class="row"><h3 style="margin:0">健康分权重</h3><button class="btn sm ghost" data-close="1" style="margin-left:auto">关闭</button></div>
    <p class="muted small">技术指标合计 ${(Object.entries(state.weights).filter(([k]) => k !== 'E').reduce((s, [, v]) => s + v, 0) * 100).toFixed(0)}%，调整后立即重算所有供应商评分与等级。</p>
    ${DIMENSIONS.map((d) => `<div class="weight-row"><span>${d.id} ${esc(d.name)}</span>
      <output>${(state.weights[d.id] * 100).toFixed(0)}%</output>
      <input type="range" min="0" max="45" value="${(state.weights[d.id] * 100).toFixed(0)}" data-w="${d.id}"/>
      <span class="muted small">当前 ${state.results.find((r) => r.id === state.activeId)?.model.perDim[d.id]?.toFixed(0) ?? '—'} 分</span></div>`).join('')}
    <div class="row" style="margin-top:14px"><button class="btn primary sm" data-apply="1">应用并重算</button>
      <button class="btn sm" data-reset="1">恢复默认</button></div>`;
  els.drawer.classList.add('open');
  els.panel.querySelectorAll('[data-w]').forEach((el) => { el.oninput = () => { el.parentElement.querySelector('output').textContent = el.value + '%'; }; });
  els.panel.querySelector('[data-apply]').onclick = () => {
    const vals = {}; els.panel.querySelectorAll('[data-w]').forEach((el) => { vals[el.dataset.w] = Number(el.value) / 100; });
    const sum = Object.values(vals).reduce((s, v) => s + v, 0) || 1;
    Object.keys(vals).forEach((k) => { vals[k] = vals[k] / sum; });
    state.weights = vals; state.template = '自定义权重'; closeDrawer(); run();
  };
  els.panel.querySelector('[data-reset]').onclick = () => { state.weights = { ...DEFAULT_WEIGHTS }; state.template = '默认技术权重'; closeDrawer(); run(); };
  els.panel.querySelector('[data-close]').onclick = closeDrawer;
}

export function openMetricDrawer(key) {
  const m = METRIC_MAP[key];
  const a = active();
  const sc = a?.model.perMetric[key];
  els.panel.innerHTML = `<div class="row"><h3 style="margin:0">${esc(m.name)}</h3>
      <span class="badge tone-${sc?.status || 'info'}" style="margin-left:auto">${sc?.score != null ? sc.score.toFixed(1) + ' 分' : '参考项'}</span>
      <button class="btn sm ghost" data-close="1">关闭</button></div>
    <dl class="kv">
      <dt>维度</dt><dd>${m.dim} ${esc(DIMENSIONS.find((d) => d.id === m.dim)?.name)}（维度权重 ${((a?.model.dimWeights[m.dim] ?? 0) * 100).toFixed(0)}%，指标权重 ${(m.weight * 100).toFixed(0)}%）</dd>
      <dt>本期值</dt><dd class="num">${esc(fmtValue(m, sc?.value))}</dd>
      <dt>口径定义</dt><dd>${esc(m.formula || '—')}</dd>
      <dt>数据源</dt><dd>${esc(m.source || '—')}</dd>
      <dt>健康区间</dt><dd class="num">目标 ${esc(fmtValue(m, m.target))} · 警戒 ${esc(fmtValue(m, m.warn))} · 红线 ${esc(fmtValue(m, m.fail))}${m.redline != null ? '（触发封顶 C 级）' : ''}</dd>
      <dt>方向</dt><dd>${m.direction === 'up' ? '越高越好' : '越低越好'}</dd>
      <dt>常见根因</dt><dd><ul class="rp-list">${(m.causes || []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul></dd>
      <dt>MCP 字段</dt><dd class="mono small">${esc(m.mcpField)}</dd>
    </dl>
    ${a ? `<div class="notice tone-bad" style="--tone:var(--site-accent)">接入真实内部接口后，本页数据由 <span class="mono">queryMetrics()</span> 的 MCP 实现提供，页面逻辑无需改动。</div>` : ''}`;
  els.drawer.classList.add('open');
  els.panel.querySelector('[data-close]').onclick = closeDrawer;
}
function closeDrawer() { els.drawer.classList.remove('open'); els.panel.innerHTML = ''; }
els.drawer.addEventListener('click', (e) => { if (e.target === els.drawer) closeDrawer(); });

function snapshot() {
  const a = active(); if (!a) return;
  const list = JSON.parse(localStorage.getItem('vh_snapshots') || '[]');
  list.unshift({ id: `${a.id}-${Date.now()}`, supplierId: a.id, name: a.supplier.name, days: state.days,
    date: new Date().toISOString().slice(0, 10), composite: a.model.composite, grade: a.model.grade.g,
    dims: a.model.perDim, issues: a.issues.length, p0: a.issues.filter((i) => i.severity === 'P0').length });
  localStorage.setItem('vh_snapshots', JSON.stringify(list.slice(0, 30)));
  flash('快照已保存到本地，可在「历史复盘与对比」查看');
}

function flash(msg) {
  const el = document.createElement('div');
  el.className = 'notice tone-good no-print';
  el.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:80;box-shadow:0 10px 30px rgba(0,0,0,.14)';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

export function exportPdf(mode) {
  if (mode) state.exportMode = mode;
  state.view = 'report';
  render();
  window.scrollTo(0, 0);
  setTimeout(() => window.print(), 120);
}

/* ---------------- render ---------------- */
const RENDERERS = {
  overview: renderOverview, funnel: renderFunnelPage, board: renderBoard, trends: renderTrends,
  diagnosis: renderDiagnosis, business: renderBusiness, history: renderHistory, report: () => '',
};

function render() {
  renderNav();
  const a = active();
  if (state.loading) { els.view.innerHTML = '<div class="empty">正在拉取指标数据…</div>'; return; }
  if (!a) { els.view.innerHTML = '<div class="empty">请至少选择一个供应商</div>'; els.report.innerHTML = ''; return; }
  const c = ctx();
  if (state.view === 'report') {
    els.view.innerHTML = `<div class="view-head no-print"><h2>PDF 报告预览</h2>
        <p>下方即导出结果（A4，技术指标约占 3/4 篇幅）。点击「导出 PDF」由浏览器打印并另存为 PDF。</p></div>
      <div class="card tight no-print"><div class="row">
        <span class="small">报告版本</span>
        ${['full', 'lite'].map((k) => `<button class="chip ${state.exportMode === k ? 'on' : ''}" data-export="${k}">${k === 'full' ? '完整版' : '精简版（3–4 页）'}</button>`).join('')}
        <label class="opt small"><input type="checkbox" data-external="1" ${state.external ? 'checked' : ''}/> 对外版脱敏（隐藏 GMV、流量占比与商务策略）</label>
        <span class="spacer"></span>
        <button class="btn primary" data-export="${state.exportMode}">导出 PDF</button>
      </div></div>
      <div class="card tight no-print"><div class="row small muted">
        <span>章节：封面 · 执行摘要+漏斗${state.exportMode === 'full' ? ' · A/B/C/D 四维详情 · 错误码' : ' · 关键指标表'} · 问题与根因 · 整改待办${state.exportMode === 'full' ? ' · 业务背景 · 口径附录' : ''}</span>
      </div></div>`;
    els.report.innerHTML = renderReport(ctx());
    els.report.style.display = 'block';
  } else {
    els.view.innerHTML = supplierTabs() + (RENDERERS[state.view] || renderOverview)(c);
    els.report.innerHTML = renderReport(c);
    els.report.style.display = 'none';
  }
  bind();
}

function supplierTabs() {
  if (state.results.length < 2) return '';
  return `<div class="tabs">${state.results.map((r) => `<button data-sup-tab="${r.id}" class="${r.id === state.activeId ? 'on' : ''}">
    ${esc(r.supplier.name)} <span class="num" style="opacity:.7">${r.model.composite.toFixed(1)}</span></button>`).join('')}</div>`;
}

function bind() {
  els.view.querySelectorAll('[data-sup-tab]').forEach((b) => { b.onclick = () => { state.activeId = b.dataset.supTab; render(); }; });
  els.view.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { state.view = b.dataset.view; render(); window.scrollTo(0, 0); }; });
  els.view.querySelectorAll('[data-metric]').forEach((b) => { b.onclick = () => openMetricDrawer(b.dataset.metric); });
  els.view.querySelectorAll('[data-dim]').forEach((b) => { b.onclick = () => { state.boardDim = b.dataset.dim; render(); }; });
  els.view.querySelectorAll('[data-trend]').forEach((b) => { b.onchange = () => { state.trendMetric = b.value; render(); }; });
  els.view.querySelectorAll('[data-trend-jump]').forEach((b) => { b.onclick = () => { state.trendMetric = b.dataset.trendJump; render(); window.scrollTo(0, 0); }; });
  els.view.querySelectorAll('[data-issue-filter]').forEach((b) => { b.onclick = () => { state.issueFilter = b.dataset.issueFilter; render(); }; });
  els.view.querySelectorAll('[data-export]').forEach((b) => { b.onclick = () => exportPdf(b.dataset.export); });
  els.view.querySelectorAll('[data-external]').forEach((b) => { b.onchange = () => { state.external = b.checked; render(); }; });
  els.view.querySelectorAll('[data-todo]').forEach((b) => { b.onchange = () => {
    state.todo = b.checked ? [...new Set([...state.todo, b.dataset.todo])] : state.todo.filter((x) => x !== b.dataset.todo);
    localStorage.setItem('vh_todo', JSON.stringify(state.todo));
  }; });
}

function renderNav() {
  const a = active();
  els.nav.innerHTML = VIEWS.map((v) => `<button data-view="${v.id}" class="${state.view === v.id ? 'on' : ''}"><i></i>${v.name}
      ${v.id === 'diagnosis' && a ? `<span class="spacer num small">${a.issues.length}</span>` : ''}</button>`).join('')
    + `<div class="nav-note">当前：${a ? esc(a.supplier.name) : '—'} · 近 ${state.days} 天<br/>
       指标 ${METRICS.filter((m) => m.scored !== false).length} 项，技术维度占权 ${(Object.keys(state.weights).filter((k) => k !== 'E').reduce((s, k) => s + state.weights[k], 0) * 100).toFixed(0)}%<br/>
       ${a ? `综合 <b class="num">${a.model.composite.toFixed(1)}</b>（${a.model.grade.g}）· 问题 ${a.issues.length} 项` : ''}</div>`;
  els.nav.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { state.view = b.dataset.view; render(); window.scrollTo(0, 0); }; });
}

run();
window.VH = { state, fmtCompact };
export { esc };
