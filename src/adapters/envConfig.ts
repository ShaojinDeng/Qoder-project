import type { RegistryOptions } from "./registry";
import { createStreamableHttpMcpTransport } from "./mcpClient";
import type { McpTransport } from "./mcpClient";

/**
 * 环境驱动的注册表配置（真实源 / 演示模式切换的唯一入口）。
 *
 * 为什么单独抽出来：
 * 1. 页面层（DashboardPage）只需要知道"要不要演示模式"，不该关心 transport
 *    怎么建、端点从哪读；
 * 2. transport 含闭包状态（MCP 会话 id），必须在模块作用域只建一次并复用，
 *    否则每次查询都重新握手，且并发页请求会互相踩 session；
 * 3. 端点与开关全部来自 `VITE_` 前缀变量，密钥不在这里出现——
 *    Authorization 头由 vite 开发服务器代理在 Node 侧注入（见 vite.config.ts），
 *    浏览器侧只访问同源路径 `/mcp/ss`，因此不存在 CORS。
 */

/** 读取布尔型环境变量（"true" 不区分大小写，其余一律 false） */
function readFlag(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/**
 * 演示模式开关。
 * 默认**关闭**：真实数据与演示数据不得混杂，需要演示时显式置 VITE_DEMO_MODE=true。
 */
export const IS_DEMO_MODE = readFlag(import.meta.env?.VITE_DEMO_MODE);

/** ss_tool MCP 端点（同源代理前缀，见 .env.example） */
export const SS_MCP_ENDPOINT =
  (import.meta.env?.VITE_MCP_SS_ENDPOINT ?? "").trim() || "/mcp/ss";

/**
 * sql_query MCP 端点（同源代理前缀，见 .env.example）。
 * 与 ss_tool 是两个独立网关，各自一条代理与一份 Token。
 */
export const SQL_MCP_ENDPOINT =
  (import.meta.env?.VITE_MCP_SQL_ENDPOINT ?? "").trim() || "/mcp/sql";

/** 懒建的 ss transport：真实模式下所有 ss 源共用同一个会话 */
let ssTransport: McpTransport | null = null;

/** 取得（并按需创建）ss_tool 的 MCP 传输层 */
export function getSsTransport(): McpTransport {
  if (!ssTransport) {
    ssTransport = createStreamableHttpMcpTransport({
      endpoint: SS_MCP_ENDPOINT,
    });
  }
  return ssTransport;
}

/** 懒建的 sql transport：与 ss 分开缓存，两者会话互不复用 */
let sqlTransport: McpTransport | null = null;

/**
 * 取得（并按需创建）sql_query 的 MCP 传输层。
 *
 * 两个选项都是实测得出的硬性要求（见 sqlRateAccuracyAdapter 文件头）：
 * - `contentMode: "text"`：网关把结果渲染成 Markdown 表格，不是 JSON；
 * - `skipInitializedNotification: true`：网关对 `notifications/initialized` 回 404。
 */
export function getSqlMcpTransport(): McpTransport {
  if (!sqlTransport) {
    sqlTransport = createStreamableHttpMcpTransport({
      endpoint: SQL_MCP_ENDPOINT,
      contentMode: "text",
      skipInitializedNotification: true,
    });
  }
  return sqlTransport;
}

/**
 * 构造默认注册表选项。
 *
 * 真实模式：接入 ss_tool 明细源（GetErrorSession，不准事件原因与归属）
 * 与 sql_query 准确率模板（请求分母与分时段趋势），`mockFallback: false`，
 * 这样任何源失败都显式降级/报错，而不会静默换成演示数据。
 * 演示模式：只注册 mock_local，看板整体带 `[演示数据]` 标记。
 */
export function createDefaultRegistryOptions(): RegistryOptions {
  if (IS_DEMO_MODE) {
    return { demoMode: true };
  }

  return {
    demoMode: false,
    mockFallback: false,
    ssErrorSession: {
      endpoint: SS_MCP_ENDPOINT,
      transport: getSsTransport(),
    },
    sqlRateAccuracy: {
      endpoint: SQL_MCP_ENDPOINT,
      transport: getSqlMcpTransport(),
    },
  };
}

/**
 * 真实模式下解析供应商名称所需的配置。
 * 复用同一个 transport，避免为主档查询另开一条 MCP 会话。
 */
export function createSsSupplierDocumentOptions(): {
  endpoint: string;
  transport: McpTransport;
} | null {
  if (IS_DEMO_MODE) return null;
  return { endpoint: SS_MCP_ENDPOINT, transport: getSsTransport() };
}
