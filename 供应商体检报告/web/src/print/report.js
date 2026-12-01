// PDF 报告：技术指标约占 3/4 篇幅，业务体量单列为背景页；lite = 精简版（面向供应商技术对接人）
import { DIMENSIONS, METRICS, METRIC_MAP } from '../data/metricDefinitions.js';
import { fmtValue, fmtCompact, fmtPct, fmtDelta } from '../lib/format.js';
import { statusOf } from '../lib/scoring.js';
import { lineChart } from '../components/charts.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toneTxt = (t) => `tone-text-${t}`;
const periodLabel = (state) => {
  const end = new Date(); const start = new Date(); start.setDate(end.getDate() - state.days + 1);
  return `${start.toISOString().slice(0, 10)} ~ ${end.toISOString().slice(0, 10)}`;
};

const head = (title, sub) => `<div class="rp-head"><span>酒店供应商技术体检报告 · ${esc(title)}</span><span>${esc(sub)}</span></div>`;
const foot = (n, external) => `<div class="rp-foot"><span>${external ? '对外版（已脱敏）' : '内部版'} · 资源运营技术中心出具</span><span>第 ${n} 页</span></div>`;

export function renderReport({ state, active: a }) {
  const lite = state.exportMode === 'lite';
  const ext = state.external;
  const m = a.model;
  const pages = [];
  let n = 0;

  /* 封面 */
  const tone = m.grade.tone === 'good' ? 'var(--good)' : m.grade.tone === 'warn' ? 'var(--warn)' : 'var(--danger)';
  pages.push(`<div class="page cover">
    <div class="brand-mark">VH</div>
    <h1>${esc(a.supplier.name)} 技术体检报告</h1>
    <div class="sub">供应商账号 ${a.id} · ${esc(a.supplier.connect)} · ${esc(a.supplier.region)} · 在线酒店 ${a.supplier.onlineHotels.toLocaleString('zh-CN')} 家</div>
    <div class="big-score" style="color:${tone}">${m.composite.toFixed(1)}</div>
    <div style="font-size:13pt;margin-top:2mm">综合健康分 · 等级 <b>${m.grade.g}</b>（${esc(m.grade.label)}）${m.capped ? '<span style="color:var(--danger)"> · 红线封顶</span>' : ''}</div>
    <div style="margin:8mm auto 0;width:88mm">${radarFallback(m)}</div>
    ${m.redlines.length ? `<div class="rp-block" style="margin:8mm auto 0;max-width:140mm;border-color:var(--danger)"><h4 style="color:var(--danger);margin:0 0 2mm">红线项</h4><ul class="rp-list">${m.redlines.map((r) => `<li>${esc(r.label)}</li>`).join('')}</ul></div>` : ''}
    <div style="margin-top:12mm;font-size:10.5pt;color:#5c6b7c">
      体检周期：${esc(periodLabel(state))}<br/>
      对比基准：${state.compare === 'yoy' ? '同比去年同期' : state.compare === 'mom' ? '环比上一周期' : '未启用'} ·
      评分模板：${esc(state.template)} ·
      生成时间：${new Date().toLocaleString('zh-CN')}
    </div>
    ${foot(1, ext)}</div>`);
  n = 1;

  /* 执行摘要 + 漏斗 */
  n++;
  const funnelRows = a.funnel.filter((s) => s.passRate != null).map((s) => `
    <div class="rp-funnel-row"><span>${esc(stagePair(s.key))}</span>
      <span class="rp-funnel-bar" style="width:${Math.max(14, (s.inCount / a.funnel[0].inCount) * 100).toFixed(1)}%;background:${s.passRate >= 0.9 ? '#0f9d76' : s.passRate >= 0.6 ? '#cf8a05' : s.passRate >= 0.3 ? '#dd6b34' : '#cf3b31'}">
        <span>${fmtCompact(s.inCount)}</span><span>${fmtPct(s.passRate, 1)}</span></span>
      <span style="text-align:right;font-family:var(--mono)">-${fmtCompact(s.loss)}</span></div>`).join('');
  pages.push(`<div class="page">${head(a.supplier.name, periodLabel(state))}
    <h2>一、执行摘要</h2>
    <ul class="rp-list" style="font-size:10.2pt">${a.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
    ${m.staleFlag ? `<div class="rp-block" style="margin-top:4mm;border-color:var(--warn)"><h4>隐性风险：以缓存陈旧换取响应性能</h4><p class="rp-list" style="list-style:none;padding:0">缓存命中率 ${fmtPct(a.dataset.agg.cacheHitRate, 1)} 与验价准确率 ${fmtPct(a.dataset.agg.priceAccuracyRate, 1)} 同向恶化，建议按入住日临近度分层设置 TTL，当日入住强制走实时价格源。</p></div>` : ''}
    <h3>二、技术链路漏斗（询价 → 确认）</h3>${funnelRows}
    <p class="rp-note">端到端确认成功率 ${fmtPct(a.funnel[a.funnel.length - 1].inCount / a.funnel[0].inCount, 3)}。漏损集中在 ${esc(worstLabel(a))}，主要原因为 ${esc(topReason(a))}。</p>
    ${!lite ? `<h3>三、下单失败错误码分布</h3><table class="rp-table"><thead><tr><th>错误码</th><th>含义</th><th class="n">次数</th><th class="n">占比</th><th>可重试</th></tr></thead>
      <tbody>${a.dataset.errorCodes.slice(0, 7).map((e) => `<tr><td class="mono">${esc(e.code)}</td><td>${esc(e.name)}</td><td class="n">${fmtCompact(e.count)}</td><td class="n">${fmtPct(e.share, 1)}</td><td>${e.retryable ? '是' : '否'}</td></tr>`).join('')}</tbody></table>` : ''}
    ${foot(n, ext)}</div>`);

  /* 各技术维度 */
  if (!lite) {
    for (const d of DIMENSIONS.filter((x) => x.id !== 'E')) {
      n++;
      const list = METRICS.filter((mm) => mm.dim === d.id && mm.scored !== false);
      const rows = list.map((mm) => {
        const val = a.dataset.agg[mm.key];
        const prev = a.previous?.agg?.[mm.key];
        const st = statusOf(mm, val);
        const chg = prev != null ? val - prev : null;
        return `<tr><td>${esc(mm.name)}</td>
          <td class="n ${toneTxt(st)}">${esc(fmtValue(mm, val))}</td>
          <td class="n">${prev != null ? esc(fmtValue(mm, prev)) : '—'}</td>
          <td class="n">${chg != null ? esc(fmtDelta(chg, mm)) : '—'}</td>
          <td class="n">${esc(fmtValue(mm, mm.target))}</td>
          <td class="n">${esc(fmtValue(mm, mm.warn))}</td>
          <td class="n">${esc(fmtValue(mm, mm.fail))}</td>
          <td class="n">${(m.perMetric[mm.key]?.score ?? 0).toFixed(1)}</td>
          <td>${st === 'good' ? '达标' : st === 'warn' ? '警戒' : st === 'bad' ? '不达标' : '严重劣化'}</td></tr>`;
      }).join('');
      const focus = list.sort((x, y) => (m.perMetric[x.key]?.score ?? 100) - (m.perMetric[y.key]?.score ?? 100))[0];
      pages.push(`<div class="page">${head(a.supplier.name, `${d.id} ${d.name}`)}
        <h2>${cnNum(n - 2)}、${d.id} ${esc(d.name)}<span style="font-size:9.5pt;font-weight:400;color:#5c6b7c">　维度分 ${m.perDim[d.id]?.toFixed(1)} / 权重 ${((m.dimWeights[d.id] ?? d.weight) * 100).toFixed(0)}%</span></h2>
        <table class="rp-table"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">对比期</th><th class="n">变化</th><th class="n">目标</th><th class="n">警戒</th><th class="n">红线</th><th class="n">得分</th><th>状态</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <h3>重点指标趋势：${esc(focus?.name)}</h3>
        ${lineChart([{ name: focus?.name, color: d.color, points: a.dataset.metrics[focus?.key]?.series || [], fill: true }],
          { height: 180, yFmt: (v) => fmtValue(focus, v), markers: [{ value: focus?.warn, label: '警戒线', color: '#cf8a05' }], events: a.dataset.events.filter((e) => e.metric === focus?.key) })}
        <h3>下钻：问题最集中的酒店</h3>
        ${hotelTable(a, d.id)}
        ${foot(n, ext)}</div>`);
    }
  } else {
    n++;
    pages.push(`<div class="page">${head(a.supplier.name, '关键技术指标')}
      <h2>三、关键技术指标（精简）</h2>${keyMetricTable(a)}${foot(n, ext)}</div>`);
  }

  /* 问题与根因 */
  n++;
  pages.push(`<div class="page">${head(a.supplier.name, '问题定位')}
    <h2>${lite ? '三' : cnNum(n - 2)}、问题清单与根因链路</h2>
    ${(lite ? a.issues.filter((i) => ['P0', 'P1'].includes(i.severity)) : a.issues).slice(0, lite ? 6 : 12).map((it) => {
    const mm = METRIC_MAP[it.metric];
    return `<div class="rp-block" style="border-left:2.5pt solid ${it.severity === 'P0' ? 'var(--danger)' : it.severity === 'P1' ? 'var(--bad)' : 'var(--warn)'}">
      <h4>[${it.severity}] ${esc(it.metricName)} · 本期 ${esc(fmtValue(mm, it.value))}（目标 ${esc(fmtValue(mm, mm.target))}）
        ${it.change?.abs != null ? `· 环比 ${esc(fmtDelta(it.change.abs, mm))}` : ''}${it.streak >= 3 ? `· 连续 ${it.streak} 天越界` : ''}</h4>
      <p style="margin:0 0 1.5mm;font-size:9.4pt">影响面：约 ${fmtCompact(it.impact)} ${esc(it.impactUnit)}${it.window ? `；异常窗口 ${esc(it.window.start)} ~ ${esc(it.window.end)}` : ''}${ext ? '' : `；健康分 ${it.score?.toFixed?.(0) ?? '—'}`}</p>
      <ol class="rp-list" style="padding-left:5mm">${it.chain.map((c) => `<li>${esc(c.label)}</li>`).join('')}</ol>
    </div>`;
  }).join('')}${foot(n, ext)}</div>`);

  /* 整改待办 */
  n++;
  const todos = a.issues.filter((i) => state.todo.includes(i.id));
  const todoSource = todos.length ? todos : a.issues.slice(0, lite ? 4 : 8);
  pages.push(`<div class="page">${head(a.supplier.name, '整改建议')}
    <h2>${lite ? '四' : cnNum(n - 2)}、优化建议与整改待办</h2>
    <table class="rp-table"><thead><tr><th>问题</th><th>归属</th><th>整改动作</th><th class="n">影响面</th><th>期限</th><th>负责人</th><th>确认签字</th></tr></thead>
      <tbody>${todoSource.flatMap((it) => [
        ['供应商技术侧', it.rec.supplier], ['我方技术侧', it.rec.ours], ['我方商务侧', ext ? [] : it.rec.biz],
      ].flatMap(([own, arr]) => (arr || []).filter((x) => x && x !== '无').slice(0, 2).map((x) => `<tr>
        <td>${esc(it.metricName)}</td><td>${esc(own)}</td><td>${esc(x)}</td>
        <td class="n">${fmtCompact(it.impact)}</td><td class="mono">${due(it.severity)}</td><td class="muted">待指派</td><td style="width:16mm"></td></tr>`)))
        .join('')}</tbody></table>
    <p class="rp-note">期限规则：P0 三个工作日内、P1 七日内、P2 两周内、P3 纳入下期迭代。整改项将在下次体检时自动比对其是否复发。</p>${foot(n, ext)}</div>`);

  /* 业务背景 + 附录 */
  if (!lite) {
    n++;
    const ag = a.dataset.agg;
    pages.push(`<div class="page">${head(a.supplier.name, '业务背景与口径')}
      <h2>${cnNum(n - 2)}、业务体量参考</h2>
      <p class="rp-note">以下为体量背景，不构成技术评价主体；对外版本默认隐藏 GMV 与流量占比。</p>
      ${ext ? '<div class="rp-block"><h4>已按对外版脱敏</h4><p class="rp-list" style="padding:0;list-style:none">GMV、询价流量占比、我方流量分配策略、商务条款建议不在对外版展示。</p></div>'
        : `<table class="rp-table"><tbody>
          <tr><td>询价请求量</td><td class="n">${fmtCompact(ag.quoteVolume)}</td><td>订单量</td><td class="n">${fmtCompact(ag.orderVolume)}</td></tr>
          <tr><td>间夜量</td><td class="n">${fmtCompact(ag.roomNights)}</td><td>GMV</td><td class="n">¥${fmtCompact(ag.gmv)}</td></tr>
          <tr><td>询价→下单转化率</td><td class="n">${fmtPct(ag.conversionRate, 3)}</td><td>单均产出 ARPO</td><td class="n">¥${Math.round(ag.gmv / Math.max(1, ag.orderVolume))}</td></tr>
          <tr><td>平均预订提前期 Leadtime</td><td class="n">${a.supplier.avgLeadtime.toFixed(1)} 天</td><td>平均连住 LOS</td><td class="n">${a.supplier.avgLos.toFixed(2)} 天</td></tr>
          <tr><td>动销酒店率</td><td class="n">${fmtPct(ag.activeHotelRate ?? 0, 1)}</td><td>退款率</td><td class="n">${fmtPct(ag.refundRate ?? 0, 1)}</td></tr>
        </tbody></table>`}
      <h2 style="margin-top:8mm">${cnNum(n - 1)}、附录：指标口径与阈值字典</h2>
      <table class="rp-table"><thead><tr><th>指标</th><th>口径 / 公式</th><th>数据源</th><th class="n">目标</th><th class="n">警戒</th><th class="n">红线</th></tr></thead>
        <tbody>${METRICS.filter((mm) => mm.scored !== false).map((mm) => `<tr>
          <td>${esc(mm.name)}</td><td style="font-size:8.6pt">${esc(mm.formula)}</td><td style="font-size:8.6pt">${esc(mm.source)}</td>
          <td class="n">${esc(fmtValue(mm, mm.target))}</td><td class="n">${esc(fmtValue(mm, mm.warn))}</td><td class="n">${esc(fmtValue(mm, mm.fail))}</td></tr>`).join('')}</tbody></table>
      <p class="rp-note" style="margin-top:4mm">评分规则：单指标分段线性映射至 0–100（达标 90–100 / 警戒 60–90 / 不达标 25–60 / 严重劣化 0–25）；维度分 = Σ(指标分 × 指标权重)；综合分 = Σ(维度分 × 维度权重)。
      红线项任一触发即封顶 C 级；缓存命中率 &gt; 90% 且验价准确率 &lt; 90% 追加陈旧惩罚。样本不足（订单 &lt; 30 或有效天数 &lt; 60%）不参与供应商横向排名。</p>
      ${foot(n, ext)}</div>`);
  }
  return pages.join('');
}

const cnNums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const cnNum = (i) => cnNums[Math.max(0, Math.min(cnNums.length - 1, i))];
const due = (sev) => { const d = new Date(); d.setDate(d.getDate() + ({ P0: 3, P1: 7, P2: 14, P3: 30 }[sev] || 14)); return d.toISOString().slice(0, 10); };
const stagePair = (key) => {
  const order = ['quote', 'priced', 'cached', 'detail', 'verified', 'booked', 'confirmed'];
  const labels = { quote: '询价请求', priced: '有价返回', cached: '命中缓存', detail: '进入详情', verified: '验价一致', booked: '下单成功', confirmed: '确认成功' };
  const i = order.indexOf(key);
  return `${labels[key]} → ${labels[order[i + 1]] || ''}`;
};
const worstLabel = (a) => {
  const s = a.funnel.filter((x) => x.passRate != null).reduce((m, x) => (x.passRate < m.passRate ? x : m), a.funnel[1]);
  return s.label;
};
const topReason = (a) => {
  const s = a.funnel.filter((x) => x.passRate != null).reduce((m, x) => (x.passRate < m.passRate ? x : m), a.funnel[1]);
  return s.reasons[0]?.label || '—';
};

function radarFallback(m) {
  const dims = DIMENSIONS.map((d) => `<div class="rp-funnel-row"><span>${d.id} ${esc(d.name)}</span>
    <span class="rp-funnel-bar" style="width:${Math.max(12, m.perDim[d.id] ?? 0).toFixed(1)}%;background:${(m.perDim[d.id] ?? 0) >= 85 ? '#0f9d76' : (m.perDim[d.id] ?? 0) >= 70 ? '#cf8a05' : (m.perDim[d.id] ?? 0) >= 55 ? '#dd6b34' : '#cf3b31'}">
    <span></span><span>${(m.perDim[d.id] ?? 0).toFixed(1)}</span></span><span style="text-align:right;font-family:var(--mono)">${(((m.dimWeights[d.id] ?? d.weight)) * 100).toFixed(0)}%</span></div>`).join('');
  return `<div style="text-align:left">${dims}</div>`;
}

function hotelTable(a, dimId) {
  const cols = {
    A: [['priceAccuracy', 'priceAccuracyRate'], ['closeOut', 'closeOutRate']],
    B: [['cacheHit', 'cacheHitRate'], ['priceAccuracy', 'priceAccuracyRate']],
    C: [['bookingFailure', 'bookingFailureRate'], ['closeOut', 'closeOutRate']],
    D: [['roomMatch', 'roomTypeMatchRate'], ['bookingFailure', 'bookingFailureRate']],
  }[dimId] || [['priceAccuracy', 'priceAccuracyRate']];
  return `<table class="rp-table"><thead><tr><th>酒店</th><th class="n">询价占比</th><th class="n">间夜</th>${cols.map(([, mk]) => `<th class="n">${esc(METRIC_MAP[mk].name)}</th>`).join('')}</tr></thead>
    <tbody>${a.dataset.hotels.slice(0, 8).map((h) => `<tr><td>${esc(h.name)} · ${esc(h.city)}</td><td class="n">${fmtPct(h.shareOfQuotes, 1)}</td>
      <td class="n">${fmtCompact(h.orders)}</td>${cols.map(([k, mk]) => `<td class="n ${toneTxt(statusOf(METRIC_MAP[mk], h[k]))}">${esc(fmtValue(METRIC_MAP[mk], h[k]))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function keyMetricTable(a) {
  const keys = ['priceAccuracyRate', 'pricedRoomRate', 'cacheHitRate', 'cacheStaleRate', 'queryP95', 'bookingFailureRate', 'confirmRate', 'shopOutRate', 'availabilitySla', 'roomTypeMatchRate'];
  return `<table class="rp-table"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">目标</th><th class="n">警戒</th><th>状态</th><th>主因方向</th></tr></thead>
    <tbody>${keys.map((k) => {
    const mm = METRIC_MAP[k]; const v = a.dataset.agg[k]; const st = statusOf(mm, v);
    return `<tr><td>${esc(mm.name)}</td><td class="n ${toneTxt(st)}">${esc(fmtValue(mm, v))}</td><td class="n">${esc(fmtValue(mm, mm.target))}</td>
      <td class="n">${esc(fmtValue(mm, mm.warn))}</td><td>${st === 'good' ? '达标' : st === 'warn' ? '警戒' : '不达标'}</td><td style="font-size:8.8pt">${esc(mm.causes?.[0] || '')}</td></tr>`;
  }).join('')}</tbody></table>`;
}
void fmtValue;
