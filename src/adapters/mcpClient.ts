import type { McpRequest, RawMcpPayload, UnknownRecord } from "@/types";

/**
 * MCP 客户端对接位（Qwen / 后端网关）。
 *
 * 现状：已接通 ss_tool（Streamable HTTP / JSON-RPC 2.0），Qwen 与后端网关仍为占位。
 * 所有真实传输实现集中在本文件，适配层其余代码不感知传输细节。
 *
 * 安全约定：
 * - 密钥不得进入前端产物：浏览器侧只访问同源代理路径（见 vite.config.ts），
 *   Authorization 头由开发服务器代理在 Node 侧注入；
 * - 本文件是唯一允许出现网络调用的适配层文件。
 */

/** 传输层实现：接后端时替换 */
export type McpTransport = (
  request: McpRequest,
) => Promise<UnknownRecord | UnknownRecord[] | null>;

export interface McpClientOptions {
  /** 网关基址，来自 VITE_MCP_QWEN_ENDPOINT 等环境变量 */
  endpoint?: string;
  /** 默认超时 ms */
  defaultTimeoutMs?: number;
  /** 默认重试次数 */
  defaultRetries?: number;
  /** 自定义传输层；缺省抛错，提示尚未接线 */
  transport?: McpTransport;
}

/** 未接线时抛出的错误码，供上层映射为 adapter_unavailable */
export const MCP_NOT_WIRED = "mcp_transport_not_configured";

/** MCP 协议版本（Streamable HTTP，实测 ss_tool 支持 2024-11-05） */
const MCP_PROTOCOL_VERSION = "2024-11-05";

/** 握手用的客户端标识 */
const MCP_CLIENT_INFO = { name: "supplier-health-check", version: "0.1.0" };

/**
 * Streamable HTTP MCP 传输层的可选配置。
 */
export interface StreamableHttpMcpOptions {
  /**
   * MCP 端点。默认取 VITE_MCP_SS_ENDPOINT，仍为空时用同源代理前缀 `/mcp/ss`，
   * 由 Vite 开发服务器转发到内网网关（同源 ⇒ 无 CORS）。
   */
  endpoint?: string;
  /**
   * 额外请求头（如网关自建鉴权）。
   * 注意：不要把 Bearer Token 放在这里——它会进入前端产物；
   * 密钥应由代理层注入。
   */
  headers?: Record<string, string>;
  /** 自定义 fetch（测试注入用） */
  fetchImpl?: typeof fetch;
  /**
   * `content[0].text` 的解析模式，缺省 `json`。
   *
   * - `json`：按业务 JSON 二次解析（ss_tool 的行为）；
   * - `text`：原样返回 `{ text }`，不做 JSON 解析。
   *   sql_query 网关把结果渲染成 **Markdown 表格**文本，强行 JSON.parse 会抛
   *   「返回内容不是合法 JSON」，因此该源必须用 text 模式，由适配层自行解析表格。
   */
  contentMode?: "json" | "text";
  /**
   * 跳过握手第二步 `notifications/initialized`，缺省 false（发送）。
   *
   * sql_query 网关对该通知返回 **404**，而实测跳过后 `initialize → tools/call`
   * 依然可用。为避免把网关的 404 误判成鉴权失败，该源显式跳过。
   */
  skipInitializedNotification?: boolean;
}

/** 浏览器侧默认同源代理前缀，与 vite.config.ts 的 SS_PROXY_PREFIX 保持一致 */
export const DEFAULT_SS_MCP_ENDPOINT = "/mcp/ss";

/** 读取构建期注入的 ss 端点（Node/测试环境下可能不存在） */
function readEnvSsEndpoint(): string {
  const value = import.meta.env?.VITE_MCP_SS_ENDPOINT;
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析 `text/event-stream` 响应体：每条 `data:` 行是一个独立 JSON-RPC 消息 */
function parseSseMessages(text: string): UnknownRecord[] {
  const messages: UnknownRecord[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "") continue;
    try {
      const parsed: unknown = JSON.parse(payload);
      if (isRecord(parsed)) messages.push(parsed);
    } catch {
      // 心跳或截断的分片，忽略即可
    }
  }

  return messages;
}

/** 取 JSON-RPC 错误信息（业务失败与传输失败统一走异常） */
function readRpcError(message: UnknownRecord | undefined): string | undefined {
  const error = message?.error;
  if (!isRecord(error)) return undefined;
  const text = error.message;
  return typeof text === "string" && text !== "" ? text : "MCP 调用返回错误";
}

/**
 * 创建 Streamable HTTP MCP 传输层（当前用于 ss_tool）。
 *
 * 协议流程（每个 transport 实例维护自己的会话，闭包内缓存 session id）：
 *   initialize → 读响应头 Mcp-Session-Id → notifications/initialized → tools/call
 *
 * 返回结构：MCP 工具把业务 JSON 以**字符串**放在 `result.content[0].text`，
 * 这里统一二次解析为对象，适配层因此可以直接按信封结构读取，不必关心 SSE 与文本包装。
 *
 * 失败处理：HTTP 非 2xx、JSON-RPC error、`result.isError` 一律抛异常，
 * 由 callMcpTool 的重试与 adapter 的错误映射接管（401/403 → auth_failed 等）。
 * 会话失效（404）会清空 session id 以便下次自动重新握手。
 */
export function createStreamableHttpMcpTransport(
  options: StreamableHttpMcpOptions = {},
): McpTransport {
  const endpoint =
    options.endpoint || readEnvSsEndpoint() || DEFAULT_SS_MCP_ENDPOINT;
  const doFetch = options.fetchImpl ?? fetch;
  const extraHeaders = options.headers ?? {};
  const contentMode = options.contentMode ?? "json";
  const skipInitializedNotification =
    options.skipInitializedNotification ?? false;

  let sessionId: string | null = null;
  let requestId = 0;
  let handshake: Promise<void> | null = null;

  const post = async (
    body: UnknownRecord,
  ): Promise<{ response: Response; text: string }> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      // MCP Streamable HTTP 要求同时接受 JSON 与 SSE
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;

    const response = await doFetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;

    const text = await response.text();
    return { response, text };
  };

  const readMessage = (
    response: Response,
    text: string,
  ): UnknownRecord | undefined => {
    const contentType = response.headers.get("content-type") ?? "";
    const parsed: unknown = contentType.includes("event-stream")
      ? parseSseMessages(text).at(0)
      : text.trim() === ""
        ? undefined
        : JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  };

  const performHandshake = async (): Promise<void> => {
    const init = await post({
      jsonrpc: "2.0",
      id: ++requestId,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: MCP_CLIENT_INFO,
      },
    });

    if (!init.response.ok) {
      throw new Error(
        `${init.response.status} ${init.response.statusText || "MCP initialize 失败"}`,
      );
    }

    // 部分网关（sql_query）未实现该通知并以 404 响应，调用方可显式跳过
    if (skipInitializedNotification) return;

    // notifications/* 不带 id，服务端以 202 确认，无需读响应体
    const notify = await post({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    if (!notify.response.ok && notify.response.status !== 202) {
      throw new Error(
        `${notify.response.status} MCP notifications/initialized 失败`,
      );
    }
  };

  const ensureSession = (): Promise<void> => {
    if (!handshake) {
      handshake = performHandshake().catch((cause: unknown) => {
        // 失败后允许下次重试，不缓存 rejected promise
        handshake = null;
        sessionId = null;
        throw cause;
      });
    }
    return handshake;
  };

  const callTool = async (
    request: McpRequest,
  ): Promise<UnknownRecord | UnknownRecord[] | null> => {
    const { response, text } = await post({
      jsonrpc: "2.0",
      id: ++requestId,
      method: "tools/call",
      params: {
        name: request.tool.tool,
        arguments: request.params ?? {},
      },
    });

    // 会话过期：清空状态，下次调用重新握手
    if (response.status === 404) {
      sessionId = null;
      handshake = null;
    }

    if (!response.ok) {
      throw new Error(
        `${response.status} ${response.statusText || "MCP 调用失败"}: ${request.tool.tool}`,
      );
    }

    const message = readMessage(response, text);
    if (!message) {
      throw new Error(`${request.tool.tool} 返回空响应`);
    }

    const rpcError = readRpcError(message);
    if (rpcError) throw new Error(rpcError);

    const result = message.result;
    if (!isRecord(result)) {
      throw new Error(`${request.tool.tool} 响应缺少 result`);
    }

    const content = result.content;
    const first =
      Array.isArray(content) && isRecord(content[0]) ? content[0] : undefined;
    const rawText = first?.text;

    if (result.isError === true || typeof rawText !== "string") {
      throw new Error(
        typeof rawText === "string" && rawText.trim() !== ""
          ? `${request.tool.tool}: ${rawText.trim()}`
          : `${request.tool.tool} 返回错误`,
      );
    }

    // 文本模式：原样交给适配层解析（sql_query 返回 Markdown 表格）
    if (contentMode === "text") {
      return { text: rawText };
    }

    // JSON 模式：工具把业务 JSON 以字符串放在 text 里，需要二次解析
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is UnknownRecord => isRecord(item));
      }
      return isRecord(parsed) ? parsed : null;
    } catch {
      throw new Error(`${request.tool.tool} 返回内容不是合法 JSON`);
    }
  };

  return async (request: McpRequest) => {
    await ensureSession();
    return callTool(request);
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 调用 MCP 工具并返回原始 payload。
 * 超时与重试在此统一处理；业务错误交由 adapter 映射为 AdapterError。
 */
export async function callMcpTool(
  request: McpRequest,
  options: McpClientOptions = {},
): Promise<RawMcpPayload> {
  const timeoutMs = request.timeoutMs || options.defaultTimeoutMs || 15000;
  const retries = Math.max(0, request.retries ?? options.defaultRetries ?? 1);
  const transport = options.transport;

  if (!transport) {
    throw new Error(
      `${MCP_NOT_WIRED}: ${request.tool.server}/${request.tool.tool} 尚未配置传输层`,
    );
  }

  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      // 指数退避：200ms, 400ms, 800ms...
      await sleep(200 * 2 ** (attempt - 1));
    }

    try {
      const raw = await withTimeout(transport(request), timeoutMs);
      return {
        tool: {
          sourceId: request.tool.sourceId,
          server: request.tool.server,
          tool: request.tool.tool,
          schemaVersion: request.tool.schemaVersion,
        },
        raw,
        latencyMs: Date.now() - startedAt,
        receivedAt: new Date().toISOString(),
      };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** 超时包装 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timeout after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 把原始 payload 拍平成记录数组。
 * MCP 工具的返回形状不统一（可能在 data.rows / result / 直接数组），
 * 这里集中处理，避免每个 adapter 各写一套。
 */
export function extractRows(
  payload: RawMcpPayload,
  rowPaths: string[] = ["data.rows", "data.items", "result", "rows", "items"],
): UnknownRecord[] {
  const { raw } = payload;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is UnknownRecord => isRecord(item));
  }
  if (!isRecord(raw)) return [];

  for (const path of rowPaths) {
    const value = path
      .split(".")
      .reduce<unknown>(
        (acc, key) => (isRecord(acc) ? acc[key] : undefined),
        raw,
      );

    if (Array.isArray(value)) {
      return value.filter((item): item is UnknownRecord => isRecord(item));
    }
  }

  return [];
}
