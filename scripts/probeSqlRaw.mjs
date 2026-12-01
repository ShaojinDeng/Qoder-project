/**
 * 临时只读探针（不纳入 npm test）：验证 sql_query 裸 SQL 路径与 Polar 字典表。
 * 用法：node scripts/probeSqlRaw.mjs [sql|dict]
 * 经 Vite dev server 的 /mcp/sql 代理，Token 在 Node 侧注入。
 */
const SQL_ENDPOINT = "http://127.0.0.1:5180/mcp/sql";

let sessionId = null;
let requestId = 0;

async function post(endpoint, body) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;

  const response = await fetch(endpoint, {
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
  return {
    status: response.status,
    message: text.trim() ? JSON.parse(text) : null,
  };
}

/** MCP 会话过期时自动重建：404 → 清 sessionId → 重新 initialize */
async function callTool(endpoint, name, args, attempt = 0) {
  if (sessionId === null) {
    await post(endpoint, {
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

  const result = await post(endpoint, {
    jsonrpc: "2.0",
    id: ++requestId,
    method: "tools/call",
    params: { name, arguments: args },
  });

  if (result.status === 404 && attempt < 1) {
    sessionId = null;
    return callTool(endpoint, name, args, attempt + 1);
  }
  if (result.message?.error) {
    return { error: JSON.stringify(result.message.error).slice(0, 400) };
  }
  return { text: result.message?.result?.content?.[0]?.text ?? null };
}

const mode = process.argv[2] ?? "sql";

const DAILY_SQL = [
  "SELECT DATE_FORMAT(log_time, '%Y-%m-%d') AS stat_date,",
  "COUNT(*) AS total_cnt,",
  "SUM(CASE WHEN issue_id = 0 THEN 1 ELSE 0 END) AS accurate_cnt,",
  "SUM(CASE WHEN issue_id <> 0 THEN 1 ELSE 0 END) AS problem_cnt",
  "FROM rate_accuracy_supplier",
  "WHERE supplier_id = 1589",
  "AND log_time >= '2026-11-23 00:00:00'",
  "AND log_time <= '2026-11-24 23:59:59'",
  "GROUP BY DATE_FORMAT(log_time, '%Y-%m-%d')",
  "ORDER BY stat_date",
].join(" ");

const ISSUE_SQL = [
  "SELECT issue_id, COUNT(*) AS cnt,",
  "COUNT(DISTINCT session_id) AS sessions",
  "FROM rate_accuracy_supplier",
  "WHERE supplier_id = 1589",
  "AND log_time >= '2026-11-23 00:00:00'",
  "AND log_time <= '2026-11-24 23:59:59'",
  "GROUP BY issue_id ORDER BY cnt DESC LIMIT 20",
].join(" ");

const DICT_SQL =
  "SELECT IssueId, Side, Owner, NameCn FROM am_channel_issue_dict ORDER BY IssueId LIMIT 40";

async function main() {
  if (mode === "dict") {
    const started = Date.now();
    const out = await callTool(SQL_ENDPOINT, "query_appdb_polar", {
      sql: DICT_SQL,
      chart: "none",
    });
    console.log("elapsed", Date.now() - started, "ms");
    console.log(out.error ?? String(out.text).slice(0, 3000));
    return;
  }

  for (const [label, sql] of [
    ["daily", DAILY_SQL],
    ["issue", ISSUE_SQL],
  ]) {
    const started = Date.now();
    const out = await callTool(SQL_ENDPOINT, "query_rate_accuracy", {
      sql,
      chart: "none",
    });
    console.log(`--- ${label} --- elapsed`, Date.now() - started, "ms");
    console.log(out.error ?? String(out.text).slice(0, 1500));
  }
}

main().catch((error) => console.log("FATAL", error.message));
