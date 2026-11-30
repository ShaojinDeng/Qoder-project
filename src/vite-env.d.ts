/// <reference types="vite/client" />

/**
 * MCP / 后端对接位的环境变量声明。
 * 真实密钥不得进入前端产物，这里只放"是否启用/端点地址"这类非敏感配置。
 */
interface ImportMetaEnv {
  /** 是否强制演示模式（全部走 mock_local 适配器） */
  readonly VITE_DEMO_MODE?: string;
  /** Qwen MCP 网关地址 */
  readonly VITE_MCP_QWEN_ENDPOINT?: string;
  /** ss_tool MCP 网关地址（验价准确率真实源） */
  readonly VITE_MCP_SS_ENDPOINT?: string;
  /** 后端采购域 API 基址 */
  readonly VITE_BACKEND_API_BASE?: string;
  /** 口径注册表版本，缺省取构建时间 */
  readonly VITE_METRIC_SCHEMA_VERSION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
