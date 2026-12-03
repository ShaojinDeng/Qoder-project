/**
 * 应用级常量。
 * 这里只放"工程状态/元信息"，不放任何业务数字（业务数字一律来自数据源或 utils 计算）。
 */

import type { ISODate } from "@/types";

export const APP_NAME = "供应商指标看板与体检工具";

export const APP_VERSION = "0.1.0";

/** 口径注册表版本：口径变更时递增，并写入报告 meta.origin.schemaVersion */
/** 2026.11.2：不准事件与归属类指标数据源切换为 ss_tool（见 metricDefinitions caveats） */
/**
 * 2026.11.3：ss_tool 不准事件源由聚合树（GetRateAccuracyStatisticsAsync）
 * 切换为平铺明细（GetErrorSession）+ 分层抽样加权；归属口径据实测收紧为
 * 恒供应商侧（见 metricDefinitions 的 SS_SAMPLING_CAVEAT / SS_ATTRIBUTION_CAVEAT）。
 */
/**
 * 2026.11.4：接入 sql_query 准确率模板（供应商准确率概览 + 按小时趋势）作为
 * 查价量级与供应商准确率的权威分母源；`search_request_count` /
 * `search_accuracy_rate` 的分母口径由"查价请求"收紧为"到达 SS 的验价回源样本"，
 * `inaccuracy_event_count` 改为不计分（绝对量级不可跨供应商比较）；
 * 综合健康度新增维度覆盖率标注，避免部分接入时总分被误读。
 */
/**
 * 2026.12.1：新增展示分组口径（技术指标 80% / 业务表现 20%，仅分层组织看板与报告，
 * 五维打分权重不变）；新增 `search_fail_rate`（与准确率互补、同源真实数据）与
 * `cache_hit_rate` / `ttv_total_amount` / `order_count` / `los_avg_nights` /
 * `leadtime_avg_days`（数据源未接线，no_data 占位）。全部新指标 scored: false。
 */
/**
 * 2026.12.2：`search_accuracy_rate` 表述修正为「供应商准确率」（原「报价准确率」），
 * 并明确业务定义：查价与验价一致即为准确、不一致即为不准；口径立场改为直接采用
 * sql 源给出的供应商准确率（准确数 / 总请求数），聚合层仅做分片等价求和，不重新
 * 判定、不二次加工（数值口径与源侧一致，本次为表述与命名修正，取数实现不变）。
 */
export const METRIC_SCHEMA_VERSION = "2026.12.2";

/** 报告模板版本 */
export const REPORT_TEMPLATE_VERSION = "1.0.0";

/**
 * 默认查询锚点日（"今天"）。
 *
 * 为什么写死：utils/time 的一切窗口计算都要求调用方显式传入 today，
 * 以保证可复现、可测试。演示阶段用固定锚点，接真实后端后
 * 由页面层用服务端下发的当前日期替换，组件与 utils 无需改动。
 */
export const DEFAULT_QUERY_TODAY: ISODate = "2026-10-31";

/**
 * 解析当前运行模式下的查询锚点日。
 *
 * 真实模式用"运行主机当天"，这样"近 7 天"始终对齐最新的真实数据；
 * 演示模式仍用固定锚点 DEFAULT_QUERY_TODAY，保证同一份演示数据
 * 在任何时间点打开都得到同一个窗口与同一组数字（可复现）。
 *
 * 时区：按默认统计时区（UTC+8）取当天，避免 UTC 零点前后差一天。
 */
export function resolveQueryToday(isDemo: boolean): ISODate {
  if (isDemo) return DEFAULT_QUERY_TODAY;

  // 转成东八区的本地日期字符串（UTC+8，与业务归属日口径一致）
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}
