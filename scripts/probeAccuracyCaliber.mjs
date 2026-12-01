/**
 * 临时只读探针（不纳入 npm test）：核对"准确"的判定口径。
 * 比较三条路径在同一窗口下的准确数：
 *   A. 模板 4「供应商准确率概览」的 准确数 / 准确率%
 *   B. 裸 SQL：issue_id = 0 记为准确
 *   C. 裸 SQL：issue_id IN (0,1001,1002) 记为准确（1001/1002 字典标注"视为准确"）
 * 用法：node scripts/probeAccuracyCaliber.mjs [supplierId] [start] [end]
 */
const SQL_ENDPOINT = "http://127.0.0.1:5180/mcp/sql";

const supplierId = process.argv[2] ?? "1589";
const start = process.argv[3] ?? "2026-11-01";
const end = process.argv[4] ?? "2026-11-30";

let sessionId = null;
let requestId = 0;

async function post(body) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;

  const response = await fetch(SQL_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const next = response.headers.get("mcp-session-id");
  if (next) sessionId = next;

  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        return { status: response.status, message: JSON.parse(payload) };
      } catch {
        /* heartbeat */
      }
    }
    return { status: response.status, message: null };
  }
  return { status: response.status, message: text.trim() ? JSON.parse(text) : null };
}

async function callTool(name, args, attempt = 0) {
  if (sessionId === null) {
    await post({
      jsonrpc: "2.0",
      id: ++requestId,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "probe", version: "0.0.1" },
      },
    });
  }

  const result = await post({
    jsonrpc: "2.0",
    id: ++requestId,
    method: "tools/call",
    params: { name, arguments: args },
  });

  if (result.status === 404 && attempt < 1) {
    sessionId = null;
    return callTool(name, args, attempt + 1);
  }
  if (result.message?.error) {
    return { error: JSON.stringify(result.message.error).slice(0, 400) };
  }
  return { text: result.message?.result?.content?.[0]?.text ?? null };
}

const WHERE = `WHERE supplier_id = ${supplierId} AND log_time >= '${start} 00:00:00' AND log_time <= '${end} 23:59:59'`;

const SQL_B = `SELECT COUNT(*) AS total_cnt, SUM(CASE WHEN issue_id = 0 THEN 1 ELSE 0 END) AS accurate_cnt FROM rate_accuracy_supplier ${WHERE}`;
const SQL_C = `SELECT COUNT(*) AS total_cnt, SUM(CASE WHEN issue_id IN (0,1001,1002) THEN 1 ELSE 0 END) AS accurate_cnt FROM rate_accuracy_supplier ${WHERE}`;
const SQL_DIST = `SELECT issue_id, COUNT(*) AS cnt FROM rate_accuracy_supplier ${WHERE} GROUP BY issue_id ORDER BY cnt DESC LIMIT 40`;

async function main() {
  for (const [label, tool, args] of [
    ["A 模板4概览", "template_rate_accuracy", {
      template_id: 4,
      chart: "none",
      params: { supplierId: Number(supplierId), beginTime: `${start} 00:00:00`, endTime: `${end} 23:59:59` },
    }],
    ["B 裸SQL issue_id=0", "query_rate_accuracy", { sql: SQL_B, chart: "none" }],
    ["C 裸SQL 含1001/1002", "query_rate_accuracy", { sql: SQL_C, chart: "none" }],
    ["D issue_id 分布", "query_rate_accuracy", { sql: SQL_DIST, chart: "none" }],
  ]) {
    const startedAt = Date.now();
    const out = await callTool(tool, args);
    console.log(`--- ${label} --- elapsed ${Date.now() - startedAt}ms`);
    console.log(out.error ?? String(out.text).slice(0, 2000));
  }
}

main().catch((error) => console.log("FATAL", error.message));
