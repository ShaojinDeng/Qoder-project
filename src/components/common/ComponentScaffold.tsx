import { Construction } from "lucide-react";

/**
 * 组件占位外壳。
 *
 * 项目初始化阶段，各业务组件只落地"props 契约 + 分层约束"，
 * 视觉实现留到看板开发阶段。占位块刻意不含任何业务数字。
 */

export interface ComponentScaffoldProps {
  /** 组件名，如 `FilterBar` */
  name: string;
  /** 该组件在分层中的职责一句话 */
  responsibility: string;
  /** 数据来源说明，提醒后续实现者数字从哪来 */
  dataSource: string;
  className?: string;
}

export function ComponentScaffold({
  name,
  responsibility,
  dataSource,
  className,
}: ComponentScaffoldProps) {
  return (
    <div
      className={`rounded-card border border-dashed border-border-strong bg-surface-muted p-4 ${className ?? ""}`.trim()}
    >
      <div className="flex items-center gap-2">
        <Construction
          className="size-4 shrink-0 text-text-subtle"
          aria-hidden="true"
        />
        <code className="font-mono text-xs font-semibold text-text-muted">
          {name}
        </code>
        <span className="rounded-control border border-border bg-surface px-1.5 font-mono text-[11px] leading-[18px] text-text-subtle">
          待实现
        </span>
      </div>
      <p className="mt-2 text-xs text-text-muted">{responsibility}</p>
      <p className="mt-1 text-xs text-text-subtle">数据来源：{dataSource}</p>
    </div>
  );
}

export default ComponentScaffold;
