import path from "node:path";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** 浏览器侧访问 ss_tool MCP 的同源前缀（VITE_MCP_SS_ENDPOINT 默认值） */
export const SS_PROXY_PREFIX = "/mcp/ss";

/** 浏览器侧访问 sql_query MCP 的同源前缀（VITE_MCP_SQL_ENDPOINT 默认值） */
export const SQL_PROXY_PREFIX = "/mcp/sql";

/** 一条 MCP 代理的接线描述：前缀 + 读取上游与 Token 的环境变量名 */
interface McpProxySpec {
  /** 同源前缀，浏览器侧只请求该路径 */
  prefix: string;
  /** 上游真实地址的环境变量名（不带 VITE_ 前缀，不进前端产物） */
  upstreamVar: string;
  /** Bearer Token 的环境变量名，只在 Node 侧读取并注入转发请求头 */
  tokenVar: string;
  /** 服务可读名，用于错误提示 */
  label: string;
  /** 上游未带 pathname 时的缺省路径 */
  defaultPath?: string;
}

/** ss_tool MCP（供应商主档 + 验价不准明细） */
const SS_PROXY_SPEC: McpProxySpec = {
  prefix: SS_PROXY_PREFIX,
  upstreamVar: "MCP_SS_UPSTREAM",
  tokenVar: "MCP_SS_TOKEN",
  label: "ss_tool MCP",
};

/**
 * sql_query MCP（SelectDB rateaccuracy，准确率概览与分时段趋势模板）。
 * 上游本身以 `/mcp` 结尾，与 ss_tool 的 rewrite 规则一致。
 */
const SQL_PROXY_SPEC: McpProxySpec = {
  prefix: SQL_PROXY_PREFIX,
  upstreamVar: "MCP_SQL_UPSTREAM",
  tokenVar: "MCP_SQL_TOKEN",
  label: "sql_query MCP",
};

/**
 * 开发服务器代理：把同源 `/mcp/*` 转发到内网 MCP 网关，并在**服务端**补
 * `Authorization` 头。这样 Bearer Token 只存在于 vite 进程的环境变量里，
 * 不会被打进前端产物，浏览器侧也不需要处理跨域（同源即无 CORS）。
 *
 * MCP Streamable HTTP 的响应可能是 `text/event-stream`，
 * 因此关闭缓冲、透传响应头，保证 `Mcp-Session-Id` 能回到浏览器。
 *
 * 安全约定：上游地址与 Token **只**从 `.env.local` 读取，仓库里不留任何默认值，
 * 避免把公司内网域名或密钥提交进版本库。未配置时返回明确的 503 说明，
 * 而不是把请求发往一个编造的地址。
 */
function buildMcpProxy(
  env: Record<string, string>,
  spec: McpProxySpec,
): ProxyOptions {
  const target = (env[spec.upstreamVar] ?? "").trim();
  const token = env[spec.tokenVar];

  if (!target) {
    // 未配置上游：返回一个不发请求的占位代理，错误信息指向 .env.local
    return {
      target: "http://127.0.0.1:0",
      configure: (proxy) => {
        proxy.on("error", (_err, _req, res) => {
          if ("writeHead" in res && !res.headersSent) {
            res.writeHead(503, { "content-type": "application/json" });
          }
          if ("end" in res) {
            res.end(
              JSON.stringify({
                error: `未配置 ${spec.upstreamVar}，请在 .env.local 中填写 ${spec.label} 上游地址`,
              }),
            );
          }
        });
      },
    };
  }

  // http-proxy 会把 target 自带的 pathname 与 rewrite 后的路径**拼接**，
  // 因此 target 只保留 origin，上游真实路径（默认 /mcp）由 rewrite 显式写出，
  // 否则会请求到 /mcp/mcp 而被上游返回 404。
  const upstream = new URL(target);
  const upstreamPath =
    upstream.pathname.replace(/\/+$/, "") || spec.defaultPath || "/mcp";

  return {
    target: upstream.origin,
    changeOrigin: true,
    secure: false,
    rewrite: (requestPath: string) =>
      upstreamPath + requestPath.slice(spec.prefix.length),
    configure: (proxy) => {
      proxy.on("proxyReq", (proxyReq) => {
        if (token) proxyReq.setHeader("authorization", `Bearer ${token}`);
      });
      proxy.on("proxyRes", (proxyRes) => {
        // SSE 分块响应：去掉上游长度头，避免浏览器按错误长度截断事件流
        delete proxyRes.headers["content-length"];
      });
      proxy.on("error", (_err, _req, res) => {
        if ("writeHead" in res && !res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
        }
        if ("end" in res) {
          res.end(JSON.stringify({ error: `${spec.label} 代理转发失败` }));
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // 第三个参数传 "" 才能读到不带 VITE_ 前缀的变量（MCP_SS_TOKEN / MCP_SS_UPSTREAM）
  const env = loadEnv(mode, process.cwd(), "");

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      // 固定端口 + strictPort：避免与本机其他项目的 Vite 实例静默共用 5173
      port: 5180,
      strictPort: true,
      host: true,
      open: false,
      proxy: {
        [SS_PROXY_PREFIX]: buildMcpProxy(env, SS_PROXY_SPEC),
        [SQL_PROXY_PREFIX]: buildMcpProxy(env, SQL_PROXY_SPEC),
      },
    },
    preview: {
      port: 4180,
      strictPort: true,
      host: true,
    },
    build: {
      target: "es2022",
      sourcemap: true,
    },
  };
});
