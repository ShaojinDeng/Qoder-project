/**
 * 真实链路联调探针（本地一次性验证，不纳入 npm test）。
 * 经 Vite 开发服务器的 /mcp/ss 代理，跑完整取数 → 聚合 → 报告构建链路。
 */
import {
  createAdapterRegistry,
  fetchSsSupplierProfile,
  toFallbackSupplierProfile,
} from "@/adapters";
import { createStreamableHttpMcpTransport } from "@/adapters/mcpClient";
import { loadSupplierSnapshot } from "@/hooks/useSupplierMetrics";
import { buildReport } from "@/utils/report";
import { createWindowFromPreset } from "@/utils/time";

const today = process.env.PROBE_TODAY ?? "2026-11-29";
const supplierCode = process.env.PROBE_SUPPLIER ?? "1908";
const endpoint = "http://127.0.0.1:5180/mcp/ss";

const transport = createStreamableHttpMcpTransport({ endpoint });

const registry = createAdapterRegistry({
  demoMode: false,
  mockFallback: false,
  ssErrorSession: { endpoint, transport },
});

const profileOutcome = await fetchSsSupplierProfile(supplierCode, {
  endpoint,
  transport,
});
const supplier = profileOutcome.ok
  ? profileOutcome.value
  : toFallbackSupplierProfile(supplierCode);

console.log(
  "supplier:",
  supplier.code,
  supplier.name,
  "| profile:",
  profileOutcome.ok ? "real" : "fallback(code placeholder)",
);

const window = createWindowFromPreset("last_7d", today);
const query = { supplierCode, window, compareMode: "none" as const };
console.log("window:", window.start, "~", window.end);

const state = await loadSupplierSnapshot({
  registry,
  query,
  generatedAt: new Date().toISOString(),
  supplier,
});

console.log("status:", state.status, "| isEmpty:", state.isEmpty);
console.log("sources:", state.sources);
console.log(
  "records:",
  state.dataset?.records.length ?? 0,
  "| provenance:",
  state.dataset?.origin.provenance,
);
console.log(
  "errors:",
  state.errors.map((e) => `${e.source}:${e.code}`).join(", ") || "(none)",
);

if (state.snapshot) {
  const interesting = [
    "inaccuracy_event_count",
    "supplier_side_fail_share",
    "pending_investigation_share",
    "price_verify_match_rate",
    "end_to_end_conversion_rate",
    "p95_response_ms",
    "order_success_rate",
  ] as const;

  for (const id of interesting) {
    const metric = state.snapshot.metrics[id];
    if (!metric) continue;
    console.log(
      `  ${id} = ${metric.displayValue} (${metric.status}) origin=${metric.origin.provenance}`,
    );
  }

  console.log("health:", state.snapshot.healthScore.level, state.snapshot.healthScore.totalScore);
  console.log("trends:", state.snapshot.trends.map((t) => `${t.metricId}:${t.points.length}`).join(", "));
  const trend = state.snapshot.trends.find((t) => t.metricId === "inaccuracy_event_count");
  console.log(
    "trend(inaccuracy_event_count):",
    JSON.stringify(trend?.points.map((p) => [p.label, p.value])),
  );
  console.log(
    "errorDistribution total:",
    state.snapshot.errorDistribution.totalCount,
    "| rows:",
    state.snapshot.errorDistribution.rows.length,
  );
  console.log(
    "top rows:",
    JSON.stringify(
      state.snapshot.errorDistribution.rows.slice(0, 6).map((r) => ({
        code: r.errorCode,
        label: r.errorLabel,
        count: r.count,
        share: Number(r.share?.toFixed(4)),
        party: r.ownershipParty,
      })),
    ),
  );

  const report = buildReport({
    snapshot: state.snapshot,
    query,
    ...(state.dataset ? { dataset: state.dataset } : {}),
    generatedAt: state.snapshot.generatedAt,
  });
  console.log(
    "report:",
    report.meta.title,
    "| verdict:",
    report.verdict,
    "| score:",
    report.totalScore,
    "| containsDemoData:",
    report.meta.containsDemoData,
    "| sections:",
    report.sections.map((s) => s.type).join(","),
  );
} else {
  console.log("no snapshot built");
}
