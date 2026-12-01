/**
 * 本地联调探针（一次性，可删除）：经 Vite 代理列出 sql_query 的工具与入参 schema，
 * 并对指定工具做只读试查。用法：
 *   node scripts/probeSql.mjs list
 *   node scripts/probeSql.mjs call <toolName> '<json args>'
 * Session 过期（404）时自动重新握手并重试一次。
 */
const ENDPOINT = process.env.PROBE_SQL_ENDPOINT ?? "http://127.0.0.1:5180/mcp/sql";
let sessionId = null;
let requestId = 0;

async function post(body) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;

  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  const next = response.headers.get("mcp-session-id");
  if (next) sessionId = next;

  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  let message;
  if (contentType.includes("event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        message = JSON.parse(payload);
        break;
      } catch {
        /* heartbeat */
      }
    }
  } else if (text.trim()) {
    try {
      message = JSON.parse(text);
    } catch {
      return { status: response.status, message: null, raw: text.slice(0, 600) };
    }
  }

  return { status: response.status, message };
}

async function handshake() {
  sessionId = null;
  const init = await post({
    jsonrpc: "2.0",
    id: ++requestId,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "probe-sql", version: "0.0.1" },
    },
  });
  if (init.status !== 200) throw new Error(`initialize HTTP ${init.status}`);
}

async function rpc(method, params, retried = false) {
  const result = await post({
    jsonrpc: "2.0",
    id: ++requestId,
    method,
    ...(params ? { params } : {}),
  });

  if (result.status === 404 && !retried) {
    await handshake();
    return rpc(method, params, true);
  }
  return result;
}

const mode = process.argv[2] ?? "list";

await handshake();
console.log("session:", sessionId);

if (mode === "list") {
  const tools = await rpc("tools/list", {});
  const items = tools.message?.result?.tools ?? [];
  for (const tool of items) {
    console.log("\n=== " + tool.name + " ===");
    console.log(tool.description?.split("\n").slice(0, 6).join("\n"));
    console.log("schema:", JSON.stringify(tool.inputSchema));
  }
} else if (mode === "call") {
  const name = process.argv[3];
  const args = JSON.parse(process.env.PROBE_ARGS ?? process.argv[4] ?? "{}");
  const started = Date.now();
  const out = await rpc("tools/call", { name, arguments: args });
  const text = out.message?.result?.content?.[0]?.text;
  console.log("HTTP", out.status, "| ms", Date.now() - started);
  if (typeof text !== "string") {
    console.log(JSON.stringify(out.message ?? out.raw).slice(0, 1200));
  } else {
    const limit = Number(process.env.PROBE_LIMIT ?? 4000);
    console.log(text.slice(0, limit));
    if (text.length > limit) console.log(`... [truncated ${text.length - limit} chars]`);
  }
} else {
  console.log("unknown mode", mode);
}
