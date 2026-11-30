import { IS_DEMO_MODE } from "@/adapters";
import { resolveQueryToday } from "@/constants/app";
import { DashboardPage } from "@/pages/DashboardPage";

/**
 * 应用外壳。
 *
 * 运行模式由 VITE_DEMO_MODE 决定（默认关闭 = 真实源模式）：
 * - 真实模式：锚点日取运行主机当天（按 UTC+8），"近 N 天"对齐最新真实数据；
 * - 演示模式：锚点日取固定常量，保证同一份演示数据可复现。
 * 两种模式都通过 props 注入 DashboardPage，页面与 utils 层不感知来源差异。
 */
export default function App() {
  return <DashboardPage today={resolveQueryToday(IS_DEMO_MODE)} />;
}
