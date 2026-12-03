// 统一数据契约层：页面只依赖本文件，内部 MCP 就绪后替换 fetchFromMCP 即可，页面代码不变。
// 契约详见 docs/mcp-contract.md

import { buildSupplierDataset } from '../data/mockProvider.js';
import { SUPPLIER_MAP } from '../data/suppliers.js';

const cache = new Map();
const keyOf = (ids, days, offset) => `${ids.join(',')}|${days}|${offset}`;

export async function queryMetrics({ supplierIds, days = 30, compareMode = 'mom', provider = 'mock' }) {
  const datasets = supplierIds.map((id) => {
    const k = keyOf([id], days, 0);
    if (!cache.has(k)) cache.set(k, buildSupplierDataset(id, days, 0));
    const current = cache.get(k);
    const offset = compareMode === 'yoy' ? days * 7 : days;
    const k2 = keyOf([id], days, compareMode === 'none' ? -1 : offset);
    if (compareMode !== 'none' && !cache.has(k2)) cache.set(k2, buildSupplierDataset(id, days, offset));
    const previous = compareMode === 'none' ? null : cache.get(k2);
    return { supplier: SUPPLIER_MAP[id], current, previous };
  });
  return { meta: { days, compareMode, generatedAt: new Date().toISOString(), provider }, datasets };
}

// 真实数据源占位：字段映射见 mcpField 注释，替换此实现即可上线
// eslint-disable-next-line no-unused-vars
export async function fetchFromMCP(params) {
  throw new Error('MCP 数据源未接入：请配置内部指标接口后替换 services/metricsProvider.js#fetchFromMCP');
}
