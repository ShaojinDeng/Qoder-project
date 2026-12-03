// 纯 SVG 图表原语（零依赖、打印清晰）
import { fmtCompact, fmtPct, fmtDate } from '../lib/format.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nice = (min, max) => {
  if (min === max) { return [min - 1, max + 1]; }
  const pad = (max - min) * 0.12;
  return [min - pad, max + pad];
};

export function sparkline(points, { w = 128, h = 34, color = 'var(--site-accent)', fill = true } = {}) {
  if (!points?.length) return '';
  const vals = points.map((p) => p.value);
  const [lo, hi] = nice(Math.min(...vals), Math.max(...vals));
  const x = (i) => (i / (points.length - 1)) * (w - 2) + 1;
  const y = (v) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const area = fill ? `<path d="${d}L${x(points.length - 1).toFixed(1)},${h} L1,${h}Z" fill="${color}" opacity=".09" stroke="none"/>` : '';
  const last = points[points.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${area}
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
    <circle cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.value).toFixed(1)}" r="2.2" fill="${color}"/></svg>`;
}

export function lineChart(groups, {
  height = 220, yFmt = (v) => fmtCompact(v), bands = [], events = [], anomalies = [], markers = [], showDots = false,
} = {}) {
  const all = groups.flatMap((g) => g.points.map((p) => p.value));
  [...bands, ...markers].forEach((b) => { all.push(b.value ?? b.from ?? 0, b.to ?? b.value ?? 0); });
  if (!all.length) return '<div class="empty">暂无数据</div>';
  const dates = groups[0].points.map((p) => p.date);
  const [lo, hi] = nice(Math.min(...all), Math.max(...all));
  const W = 760, H = height, L = 52, R = 14, T = 12, B = 26;
  const iw = W - L - R, ih = H - T - B;
  const x = (i) => L + (dates.length === 1 ? iw / 2 : (i / (dates.length - 1)) * iw);
  const y = (v) => T + ih - ((v - lo) / (hi - lo)) * ih;
  const ticks = 4;
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
  for (let i = 0; i <= ticks; i++) {
    const v = lo + ((hi - lo) * i) / ticks, yy = y(v);
    svg += `<line class="gl" x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}"/><text class="axis" x="${L - 8}" y="${yy + 3.5}" text-anchor="end">${esc(yFmt(v))}</text>`;
  }
  bands.forEach((b) => {
    const y1 = y(Math.min(b.to ?? b.value, hi)), y2 = y(Math.max(b.from ?? b.value, lo));
    svg += `<rect x="${L}" y="${Math.min(y1, y2)}" width="${iw}" height="${Math.abs(y2 - y1)}" fill="${b.color}" opacity="${b.opacity ?? .08}"/>`;
    if (b.label) svg += `<text class="axis mini" x="${W - R - 4}" y="${Math.min(y1, y2) + 11}" text-anchor="end">${esc(b.label)}</text>`;
  });
  markers.forEach((m) => {
    svg += `<line x1="${L}" y1="${y(m.value)}" x2="${W - R}" y2="${y(m.value)}" stroke="${m.color || '#94a3b8'}" stroke-width="1" stroke-dasharray="4 3"/>`;
    if (m.label) svg += `<text class="axis mini" x="${L + 4}" y="${y(m.value) - 4}" fill="${m.color || '#94a3b8'}">${esc(m.label)}</text>`;
  });
  const idxOf = (date) => dates.indexOf(date);
  events.filter((e) => idxOf(e.date) >= 0).forEach((e) => {
    const xx = x(idxOf(e.date));
    svg += `<line x1="${xx}" y1="${T}" x2="${xx}" y2="${T + ih}" stroke="#c2703a" stroke-width="1" stroke-dasharray="2 2" opacity=".8"><title>${esc(e.label)}</title></line>`;
    svg += `<circle cx="${xx}" cy="${T}" r="3" fill="#c2703a"><title>${esc(e.date)} ${esc(e.label)}</title></circle>`;
  });
  groups.forEach((g) => {
    const d = g.points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
    svg += `<path d="${d}" fill="none" stroke="${g.color}" stroke-width="${g.width || 1.9}" ${g.dashed ? 'stroke-dasharray="5 4"' : ''} opacity="${g.opacity ?? 1}" stroke-linejoin="round"/>`;
    if (g.fill) svg += `<path d="${d}L${x(g.points.length - 1)},${T + ih} L${x(0)},${T + ih}Z" fill="${g.color}" opacity=".07" stroke="none"/>`;
    if (showDots) g.points.forEach((p, i) => { svg += `<circle cx="${x(i)}" cy="${y(p.value)}" r="2" fill="${g.color}"><title>${esc(p.date)} ${esc(g.name)} ${esc(yFmt(p.value))}</title></circle>`; });
  });
  anomalies.forEach((a) => {
    const i = idxOf(a.date ?? a.start);
    if (i < 0) return;
    const val = a.value ?? groups[0].points[i].value;
    svg += `<circle class="anom" cx="${x(i)}" cy="${y(val)}" r="4.5"><title>${esc(a.date || a.start)} 异常${a.z ? ` · 偏离 ${(a.z * 1).toFixed(1)}σ` : ''}</title></circle>`;
  });
  const step = Math.max(1, Math.round(dates.length / 7));
  dates.forEach((dt, i) => { if (i % step === 0 || i === dates.length - 1) svg += `<text class="axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(fmtDate(dt))}</text>`; });
  svg += '</svg>';
  const legend = groups.length > 1 ? `<div class="legend">${groups.map((g) => `<span><i style="background:${g.color}${g.dashed ? ';opacity:.6' : ''}"></i>${esc(g.name)}</span>`).join('')}</div>` : '';
  return `<div class="chart-wrap">${svg}${legend}</div>`;
}

export function gauge(score, { size = 148, label = '健康分', sub = '' } = {}) {
  const r = size / 2 - 12, c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  const color = score >= 85 ? 'var(--good)' : score >= 70 ? 'var(--warn)' : score >= 55 ? 'var(--bad)' : 'var(--danger)';
  return `<svg class="gauge" viewBox="0 0 ${size} ${size}" style="--g-size:${size}px">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--track)" stroke-width="9"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"
      stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="${size / 2}" y="${size / 2 + 2}" text-anchor="middle" class="gauge-num">${score.toFixed(1)}</text>
    <text x="${size / 2}" y="${size / 2 + 22}" text-anchor="middle" class="gauge-sub">${esc(sub || label)}</text>
  </svg>`;
}

export function radar(axes, { size = 260, baseline = null, labels = true } = {}) {
  const cx = size / 2, cy = size / 2, R = size / 2 - 34;
  const n = axes.length;
  const pt = (i, v) => {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    const rr = (Math.max(0, Math.min(100, v)) / 100) * R;
    return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
  };
  let svg = `<svg class="radar" viewBox="0 0 ${size} ${size}">`;
  [25, 50, 75, 100].forEach((ring) => {
    const p = Array.from({ length: n }, (_, i) => pt(i, ring).map((v) => v.toFixed(1)).join(',')).join(' ');
    svg += `<polygon points="${p}" fill="none" class="ring"/>`;
  });
  for (let i = 0; i < n; i++) { const [px, py] = pt(i, 100); svg += `<line x1="${cx}" y1="${cy}" x2="${px}" y2="${py}" class="ring"/>`; }
  if (baseline) {
    const p = baseline.map((v, i) => pt(i, v).map((x) => x.toFixed(1)).join(',')).join(' ');
    svg += `<polygon points="${p}" class="poly-base"/>`;
  }
  const p = axes.map((a, i) => pt(i, a.value).map((x) => x.toFixed(1)).join(',')).join(' ');
  svg += `<polygon points="${p}" class="poly-main"/>`;
  axes.forEach((a, i) => {
    const [px, py] = pt(i, a.value);
    svg += `<circle cx="${px}" cy="${py}" r="3" fill="${a.color || 'var(--site-accent)'}"><title>${esc(a.label)} ${a.value.toFixed(1)}</title></circle>`;
    if (labels) {
      const [lx, ly] = pt(i, 122);
      svg += `<text x="${lx}" y="${ly + 3}" text-anchor="middle" class="axis">${esc(a.label)}</text>`;
    }
  });
  return svg + '</svg>';
}

export function hbars(items, { valueFmt = (v) => fmtCompact(v), max = null } = {}) {
  const mx = max ?? Math.max(...items.map((i) => i.value), 1);
  return `<div class="hbars">${items.map((it) => `<div class="hbar">
    <span class="hb-label">${esc(it.label)}</span>
    <span class="hb-track"><i style="width:${((it.value / mx) * 100).toFixed(1)}%;background:${it.color || 'var(--site-accent)'}"></i></span>
    <span class="hb-value">${esc(it.text ?? valueFmt(it.value))}</span></div>`).join('')}</div>`;
}

export function stackedBar(segments, { height = 14 } = {}) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  return `<div class="stacked" style="height:${height}px">${segments.map((s) =>
    `<i style="width:${((s.value / total) * 100).toFixed(2)}%;background:${s.color}" title="${esc(s.label)} ${fmtPct(s.value / total, 1)}"></i>`).join('')}</div>`;
}

export function funnelViz(stages, { compare = null } = {}) {
  const top = stages[0]?.inCount || 1;
  return `<div class="funnel">${stages.map((s, i) => {
    const width = Math.max(6, (s.inCount / top) * 100);
    const cmp = compare?.[i];
    const pass = s.passRate == null ? null : s.passRate;
    const tone = pass == null ? 'info' : pass >= 0.9 ? 'good' : pass >= 0.6 ? 'warn' : pass >= 0.3 ? 'bad' : 'danger';
    return `<div class="fn-row">
      <div class="fn-name"><b>${esc(s.label)}</b><span>${esc(s.desc)}</span></div>
      <div class="fn-bar-wrap"><div class="fn-bar tone-${tone}" style="width:${width.toFixed(1)}%">
        <span class="fn-count">${fmtCompact(s.inCount)}</span>
        ${pass != null ? `<span class="fn-rate">${fmtPct(pass, 1)}</span>` : ''}
      </div>${cmp && cmp.passRate != null && pass != null ? `<em class="fn-cmp ${cmp.passRate > pass ? 'up' : 'down'}">对比 ${fmtPct(cmp.passRate, 1)}</em>` : ''}</div>
      ${pass != null ? `<div class="fn-loss tone-${tone}">漏损 ${fmtCompact(s.loss)}</div>` : '<div class="fn-loss">终点</div>'}
    </div>`;
  }).join('')}</div>`;
}

export function scatter(points, { xLabel, yLabel, xFmt = (v) => fmtPct(v, 0), yFmt = (v) => fmtPct(v, 0), quadrants = [], size = 260 } = {}) {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const [x0, x1] = nice(Math.min(...xs), Math.max(...xs));
  const [y0, y1] = nice(Math.min(...ys), Math.max(...ys));
  const L = 46, B = 34, T = 10, R = 10, W = size + 120, H = size;
  const px = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const py = (v) => T + (H - T - B) - ((v - y0) / (y1 - y0)) * (H - T - B);
  let svg = `<svg class="chart scatter" viewBox="0 0 ${W} ${H}">`;
  quadrants.forEach((q) => {
    svg += `<rect x="${px(q.x0)}" y="${py(q.y1)}" width="${px(q.x1) - px(q.x0)}" height="${py(q.y0) - py(q.y1)}" fill="${q.color}" opacity=".08"/>`;
    if (q.label) svg += `<text class="axis mini" x="${px(q.x1) - 6}" y="${py(q.y1) + 14}" text-anchor="end" fill="${q.color}">${esc(q.label)}</text>`;
  });
  svg += `<line class="gl" x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}"/><line class="gl" x1="${L}" y1="${T}" x2="${L}" y2="${H - B}"/>`;
  points.forEach((p) => {
    svg += `<circle cx="${px(p.x).toFixed(1)}" cy="${py(p.y).toFixed(1)}" r="${p.r || 4}" fill="${p.color || 'var(--site-accent)'}" opacity=".82">
      <title>${esc(p.name)} · ${esc(xLabel)} ${xFmt(p.x)} / ${esc(yLabel)} ${yFmt(p.y)}</title></circle>`;
  });
  svg += `<text class="axis" x="${(W - R) / 2}" y="${H - 6}" text-anchor="middle">${esc(xLabel)}</text>
    <text class="axis" x="12" y="${H / 2}" transform="rotate(-90 12 ${H / 2})" text-anchor="middle">${esc(yLabel)}</text>`;
  return svg + '</svg>';
}

export function histogram(buckets, { height = 150, color = 'var(--site-accent)' } = {}) {
  const mx = Math.max(...buckets.map((b) => b.value), 1);
  const bw = 100 / buckets.length;
  return `<svg class="chart" viewBox="0 0 100 ${height / 2}" preserveAspectRatio="none">${buckets.map((b, i) => {
    const h = (b.value / mx) * (height / 2 - 12);
    return `<g><rect x="${(i * bw + bw * 0.12).toFixed(2)}" y="${(height / 2 - 8 - h).toFixed(2)}" width="${(bw * 0.76).toFixed(2)}" height="${Math.max(0.6, h).toFixed(2)}" fill="${color}" opacity="${0.55 + 0.45 * (b.value / mx)}"><title>${esc(b.label)}: ${fmtCompact(b.value)}</title></rect>
      <text x="${(i * bw + bw / 2).toFixed(2)}" y="${height / 2 - 1}" text-anchor="middle" font-size="3.4" fill="var(--site-muted)">${esc(b.label)}</text></g>`;
  }).join('')}</svg>`;
}

export function heatmap(rows, cols, cell, { cellFmt = (v) => v?.toFixed(0) } = {}) {
  return `<table class="heat"><thead><tr><th></th>${cols.map((c) => `<th>${esc(c.short || c.label)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr><th>${esc(r.label)}</th>${cols.map((c) => {
    const v = cell(r, c);
    const t = v == null ? 'info' : v >= 85 ? 'good' : v >= 70 ? 'warn' : v >= 55 ? 'bad' : 'danger';
    return `<td class="tone-${t}" title="${esc(r.label)} × ${esc(c.label)}：${v == null ? '—' : cellFmt(v)}">${v == null ? '—' : cellFmt(v)}</td>`;
  }).join('')}</tr>`).join('')}
  </tbody></table>`;
}
