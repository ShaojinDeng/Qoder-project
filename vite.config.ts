import path from "node:path";
import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** 浏览器侧访问 ss_tool MCP 的同源前缀（VITE_MCP_SS_ENDPOINT 默认值） */
const SS_PROXY_PREFIX = "/mcp/ss";

/**
 * 开发服务器代理：把同源 `/mcp/ss` 转发到内网 ss_tool MCP，并在**服务端**补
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
function buildSsProxy(env: Record<string, string>): ProxyOptions {
  const target = (env.MCP_SS_UPSTREAM ?? "").trim();
  const token = env.MCP_SS_TOKEN;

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
                error:
                  "未配置 MCP_SS_UPSTREAM，请在 .env.local 中填写 ss_tool MCP 上游地址",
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
  const upstreamPath = upstream.pathname.replace(/\/+$/, "") || "/mcp";

  return {
    target: upstream.origin,
    changeOrigin: true,
    secure: false,
    rewrite: (requestPath: string) =>
      upstreamPath + requestPath.slice(SS_PROXY_PREFIX.length),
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
          res.end(JSON.stringify({ error: "ss_tool MCP 代理转发失败" }));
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
        [SS_PROXY_PREFIX]: buildSsProxy(env),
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
