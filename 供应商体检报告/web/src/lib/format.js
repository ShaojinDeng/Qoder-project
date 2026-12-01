export const fmtNum = (v, d = 0) => (v == null || Number.isNaN(v)) ? '—' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
export const fmtPct = (v, d = 1) => (v == null || Number.isNaN(v)) ? '—' : (v * 100).toFixed(d) + '%';
export const fmtCompact = (v) => {
  if (v == null) return '—';
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
  return Math.round(v).toLocaleString('zh-CN');
};
export const fmtValue = (m, v) => {
  if (v == null) return '—';
  if (m.unit === '%') return fmtPct(v, m.digits ?? (v * 100 >= 10 ? 1 : 2));
  if (m.unit === 'ms') return Math.round(v) + ' ms';
  if (m.unit === 'min') return v.toFixed(1) + ' 分钟';
  if (m.unit === 'cny') return '¥' + fmtCompact(v);
  if (m.unit === 'day') return v.toFixed(1) + ' 天';
  if (m.unit === 'count') return fmtCompact(v);
  return String(v);
};
export const fmtDelta = (abs, m) => {
  if (abs == null) return '—';
  const s = m.unit === '%' ? (abs * 100).toFixed(2) + 'pp' : Math.abs(abs) >= 100 ? Math.round(abs).toLocaleString('zh-CN') : abs.toFixed(m.digits ?? 1);
  return (abs > 0 ? '+' : '') + s;
};
export const fmtDate = (d) => d.slice(5).replace('-', '/');
export const toneColor = (t) => ({ good: '#0f9d76', warn: '#d99100', bad: '#e2683c', danger: '#d0342c', info: '#64748b' }[t] || '#64748b');
