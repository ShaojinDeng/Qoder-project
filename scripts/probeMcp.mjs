/**
 * 本地联调探针（一次性，可删除）：经 Vite 代理走完整 MCP 握手 + 工具调用，
 * 验证 /mcp/ss 转发、鉴权注入与真实数据返回。
 * 用法：node scripts/probeMcp.mjs
 */
const ENDPOINT = "http://127.0.0.1:5180/mcp/ss";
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
        /* skip heartbeat */
      }
    }
  } else if (text.trim()) {
    message = JSON.parse(text);
  }

  return { status: response.status, message };
}

const init = await post({
  jsonrpc: "2.0",
  id: ++requestId,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "probe", version: "0.0.1" },
  },
});
console.log("initialize:", init.status, "session:", sessionId);

const notify = await post({
  jsonrpc: "2.0",
  method: "notifications/initialized",
});
console.log("initialized:", notify.status);

async function callTool(name, args) {
  const result = await post({
    jsonrpc: "2.0",
    id: ++requestId,
    method: "tools/call",
    params: { name, arguments: args },
  });

  if (result.status !== 200) {
    console.log(`${name} HTTP ${result.status}`, JSON.stringify(result.message).slice(0, 300));
    return null;
  }

  const text = result.message?.result?.content?.[0]?.text;
  if (typeof text !== "string") {
    console.log(`${name} no text content`, JSON.stringify(result.message).slice(0, 300));
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    console.log(`${name} non-JSON text:`, text.slice(0, 300));
    return null;
  }
}

const doc = await callTool("GetSupplierDocument", { id: 1908 });
const docName = doc?.data?.data?.interfaceBasicInfo?.name ?? doc?.data?.data?.data?.interfaceBasicInfo?.name;
console.log("GetSupplierDocument name:", docName ?? "(not found)", "| isSuccess:", doc?.isSuccess ?? doc?.success);

const sessions = await callTool("GetErrorSession", {
  SupplierId: 1908,
  BeginTime: "2026-11-23 00:00:00",
  EndTime: "2026-11-23 23:59:59",
  PageIndex: 1,
  PageSize: 3,
});
const page = sessions?.data?.data;
console.log("GetErrorSession total:", page?.total, "| rows:", Array.isArray(page?.data) ? page.data.length : "n/a");
if (Array.isArray(page?.data) && page.data[0]) {
  const first = page.data[0];
  console.log(
    "first row:",
    JSON.stringify({
      sessionId: first.sessionId,
      clientId: first.clientId,
      supplierAccountId: first.supplierAccountId,
      logTime: first.logTime,
      issueDescSupplier: first.issueDescSupplier,
    }),
  );
}
