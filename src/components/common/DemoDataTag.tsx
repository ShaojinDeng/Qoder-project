import type { DataOrigin } from "@/types";
import { DEMO_DATA_TAG, isDemoOrigin } from "@/adapters";

/**
 * 演示数据标记：`[演示数据]` 字面量在整个前端只允许由本组件渲染。
 *
 * 规范（SPEC.md）：
 * - 组件不得自行判断字符串，一律把 DataOrigin 传进来由 isDemoOrigin 判定；
 * - 样式统一走 index.css 的 `.demo-data-tag`，不得在组件内另配色值；
 * - 真实数据不渲染任何内容（返回 null），避免无意义的视觉噪音。
 */

export interface DemoDataTagProps {
  /** 数据来源；为 real 时组件不渲染 */
  origin?: DataOrigin;
  /** 强制显示（用于报告预览等必须保留水印的场景） */
  force?: boolean;
  /** 尺寸变体 */
  size?: "sm" | "md";
  /** 悬浮提示，说明为何是演示数据 */
  tooltip?: string;
  className?: string;
}

export function DemoDataTag({
  origin,
  force = false,
  size = "md",
  tooltip,
  className,
}: DemoDataTagProps) {
  const showDemo = force || isDemoOrigin(origin);
  if (!showDemo) return null;

  const title = tooltip ?? "演示数据：由本地 mock 适配器生成，不具备业务效力";
  const sizeClass = size === "sm" ? "scale-90 origin-left" : "";

  return (
    <span
      className={`demo-data-tag ${sizeClass} ${className ?? ""}`.trim()}
      title={title}
      role="note"
    >
      {DEMO_DATA_TAG}
    </span>
  );
}

export default DemoDataTag;
