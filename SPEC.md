# SPEC.md — 供应商指标看板与体检工具

本文档是本项目的**工程契约**。所有代码提交都必须符合此处的分层约定与三条硬规范；
如需偏离，先改本文档并说明理由，再改代码。

- 项目定位：内部工具。输入供应商编码与时间窗口，拉取多源数据，展示指标看板，
  一键导出《供应商体检报告》用于外部复盘。
- 业务域：**酒店分销供应商**全链路（查价 → 验价 → 下单），
  指标与漏斗阶段均按该链路建模。
- 当前状态：**取数链路已打通**。类型契约、演示数据适配器、确定性聚合、
  统一快照与报告导出均已落地；`src/pages/DashboardPage.tsx` 以表格形态
  如实呈现链路各环节结果，用于验证数字与口径。
  下一阶段在此基础上接入 ECharts 图表与报告预览交互（见 §9）。

---

## 1. 技术栈

| 领域 | 选型 | 版本 | 说明 |
| --- | --- | --- | --- |
| UI 框架 | React | ^19.2 | 函数组件 + Hooks，不引入 class 组件 |
| 语言 | TypeScript | ~5.9 | `strict` + `noUnusedLocals` + `noImplicitReturns` |
| 构建 | Vite | ^7.2 | `@` 别名指向 `./src` |
| 样式 | Tailwind CSS | ^4.1 | 通过 `@tailwindcss/vite` 插件；设计令牌见 `src/index.css` 的 `@theme` |
| 图表 | ECharts | ^6.0 | 漏斗、趋势、雷达 |
| 图标 | lucide-react | ^0.545 | 按钮内一律用图标库，不手绘 SVG |
| 测试 | Vitest | ^3.2 | 只测纯函数与确定性产物 |
| 规范 | ESLint 9 (flat config) + Prettier 3 | — | `npm run lint` / `npm run format` |

图表库选 ECharts 而非 Recharts：转化漏斗、健康度雷达、带断点的趋势线是本项目核心图形，
ECharts 对这三类的开箱支持与打印/导出表现更好。

PDF 导出**不引入 PDF 生成库**，走浏览器打印视图（见 §7）。

---

## 2. 分层架构

数据严格单向流动，**下层不得反向依赖上层**：

```
外部数据源（Qwen MCP 查价/订单、ss_tool 验价准确率、后端分销 API、mock_local）
        |  RawMcpPayload：原始 JSON，保留用于追溯
        v
adapters/    多 MCP 数据源接入、清洗与口径对齐
             registry 按域路由 + 降级 -> adapter.probe()/fetch()
             -> normalize：字段映射、单位换算、时区归一、跨源冲突检测
        |  NormalizedRecord[]：同一套字段名 / 单位 / 时区
        v
utils/       确定性聚合计算（纯函数，无 AI，无随机）
             math -> time -> format -> aggregate -> scoring -> snapshot
        |  MetricValue / FunnelModel / TrendSeriesModel
        |  ErrorDistributionModel / HealthScoreModel
        v
utils/snapshot.buildSnapshot -> SupplierMetricSnapshot
        |                                    \
        v                                     v
components/  只渲染，不计算            utils/report/  报告构建与导出
             FilterBar / KpiCard        buildReport -> sections
             FunnelChart / TrendChart   -> Markdown / 打印视图
             ErrorDistributionTable     零计算：只选择、排序、措辞映射
             ReportPreview
        ^                                     ^
        |  props（只读模型） / 回调            |
        |                                     |
hooks/useSupplierMetrics   取数状态机：参数校验、并发取数、竞态防护、
        |                  空结果与降级判定
        v
pages/DashboardPage  编排：发起查询 -> 组装快照 -> 分发组件 -> 触发导出

横切层：types/（全层共享契约）、constants/（工程元信息）、
        adapters/metricDefinitions（口径唯一来源）
```

依赖方向只能是 pages -> hooks/components -> utils -> adapters -> types。
`utils` 与 `components` 都不得反向调用页面；`adapters` 不得引用 `utils` 的聚合函数；
`hooks` 是页面与 utils/adapters 之间唯一的状态桥，组件不得自行取数。

### 2.1 各层职责边界

**`src/types/`** — 统一数据契约，无运行时代码（除类型）。
业务代码只允许 `import type { ... } from "@/types"`，不得跨层直接引用具体文件，避免循环依赖。

| 文件 | 内容 |
| --- | --- |
| `common.ts` | `DataOrigin` / `DataProvenance` / `Result<T,E>` / `AdapterError` |
| `query.ts` | `TimeWindow`（含 `timezone`，默认 `Asia/Shanghai`）/ `TimeWindowPreset` / `CompareMode` / `SupplierQuery`（页面侧别名 `QueryParams`）/ `QueryStatus` / `QueryOutcome` |
| `metrics.ts` | `MetricDefinition`（口径契约）/ `MetricValue`（含 `comparison`）/ `MetricId`（11 项）/ `FailureStage` / `OwnershipParty` / `KpiCardModel` / `TrendSeriesModel` / `FunnelModel` / `ErrorDistributionModel` / `DomainScoreModel` / `HealthScoreModel` / `SupplierProfile` / `SupplierMetricSnapshot` |
| `mcp.ts` | `McpToolDescriptor` / `NormalizedRecord` / `FieldMapping` / `AdaptedDataset` / `SupplierDataAdapter` |
| `report.ts` | `HealthReportModel` / `ReportSection<TId>` / 11 个章节 payload / `ReportExportOptions` |

**`src/adapters/`** — 数据清洗与口径对齐层，也是 Qwen / 后端的对接位。

| 文件 | 职责 |
| --- | --- |
| `metricDefinitions.ts` | **口径唯一来源**：11 个指标的 `METRIC_DEFINITIONS` + 派生口径 `DERIVED_DEFINITIONS`（漏斗 / 健康度 / 错误分布）+ 域标签与权重 + `isScoredMetric` |
| `normalize.ts` | 纯函数归一化：字段映射、单位换算、时区归一、枚举映射、跨源冲突检测 |
| `fieldMappings.ts` | 各数据源字段名 -> 归一化字段的映射表 |
| `mcpClient.ts` | `callMcpTool`：超时、重试、错误归一化为 `AdapterError` |
| `qwenAdapter.ts` | Qwen MCP 对接位（查价域 / 订单域），未接线时 `probe()` 返回 false 并降级 |
| `ssAdapter.ts` | **真实源** ss_tool `GetRateAccuracyStatisticsAsync`：拆统一信封、分页（终止条件 = `data.total` 即 L1 聚合组数）、把深度可变的聚合树拍平为叶子事件（`dataList` 为空且携带 `sessionId` 才算事件，树上 `totalCount` 一律不采信）、推导归属方 / 错误编码 / 唯一 refNo 后交给 `normalizeRecords`。未配置 `RegistryOptions.ss` 时不实例化，接线后应同时置 `mockFallback: false` 防止演示数据与真实数据混合（`mergeOrigins` 会判为 `mixed`） |
| `mockAdapter.ts` | 本地演示数据适配器 `mock_local`，前端自测与无网络时使用；窗口内无记录时返回 `empty_result` |
| `demoData.ts` | 种子 LCG 确定性演示数据（同种子必得同结果）+ 演示供应商目录与画像 |
| `demo.ts` | `DEMO_DATA_TAG` / `DEMO_WATERMARK_TEXT` / `isDemoOrigin` / `mergeOrigins` |
| `registry.ts` | `fetchAdaptedDataset`：**页面唯一的取数入口**，按域路由 + 降级 + 合并 |

**`src/utils/`** — 确定性聚合计算。全部为纯函数，输入相同则输出相同。

| 文件 | 职责 |
| --- | --- |
| `math.ts` | `safeDivide` / `ratio` / `ppm` / `round` / `mean` / `median` / `stdDev` / `normalizeToScore`。分母为 0 或无数据一律返回 `null`，**不用 0 兜底** |
| `time.ts` | UTC 日期解析、窗口预设、环比窗口、分桶（`bucketStart` / `enumerateBuckets`）、`windowLabel` |
| `format.ts` | **`displayValue` 的唯一生成处**：`formatMetricValue` / `formatPercent` / `formatDelta` / `formatCurrency` / `NO_DATA_TEXT` / 健康度色值与样式类 |
| `aggregate.ts` | `METRIC_EXTRACTORS`（按 `MetricId` 全覆盖）、`computeMetric` / `computeTrendSeries` / `computeFunnel` / `computeErrorDistribution`（帕累托阈值 0.8）/ `findFunnelBottleneck` |
| `scoring.ts` | `scoreMetric` / `computeDomainScore` / `computeHealthScore`（域权重加权）/ `toRadarData` / 等级与结论边界 |
| `snapshot.ts` | `buildSnapshot`：把 `AdaptedDataset` 组装成 `SupplierMetricSnapshot` |
| `report/` | `buildReport` / `sections` / `verdict` / `actions` / `exportMarkdown` / `exportPrint` |

**`src/components/`** — 只渲染，不计算。

| 目录 | 组件 | 消费的模型 |
| --- | --- | --- |
| `filter/` | `FilterBar` | `SupplierQuery`（受控） |
| `kpi/` | `KpiCard` | `KpiCardModel` |
| `charts/` | `FunnelChart` | `FunnelModel` + `bottleneckKey` |
| `charts/` | `TrendChart` | `TrendSeriesModel[]` |
| `tables/` | `ErrorDistributionTable` | `ErrorDistributionModel` |
| `report/` | `ReportPreview` | `HealthReportModel` + `ReportExportOptions` |
| `common/` | `DemoDataTag` | `DataOrigin` — `[演示数据]` 的唯一合法渲染处 |
| `common/` | `ComponentScaffold` | 占位外壳，初始化阶段使用 |

**`src/hooks/`** — 取数状态层，页面与 utils/adapters 之间唯一的桥。

| 文件 | 职责 |
| --- | --- |
| `useSupplierMetrics.ts` | `createDefaultQuery` / `validateQuery` / `loadSupplierSnapshot`（纯函数，可单测）/ `useSupplierMetrics`（React 状态）/ `toQueryOutcome` |

状态机约定（`QueryStatus`）：

| 状态 | 触发条件 | UI 义务 |
| --- | --- | --- |
| `idle` | 尚未发起查询 | 提示先选择供应商与窗口 |
| `loading` | 取数中 | 禁用筛选栏，显示进行态 |
| `success` + `isEmpty` | 数据源可用但窗口内无记录（错误码全为 `empty_result`） | 渲染**空状态**，不得按 0 呈现 |
| `partial` | 部分数据源失败 | 降级展示，并**显式列出失败源与错误码** |
| `error` | 全部数据源失败且非空结果，或入参校验不通过 | 显示错误原因，保留上次入参以便重试 |

竞态与可复现：

- 请求带自增序号，晚到的旧响应**不得覆盖**新响应（快速切换供应商时尤为关键）；
- 注册表在挂载时创建一次（`RegistryOptions` 可能含不可序列化的 transport 回调）；
- 开启环比时并行拉取上一个等长周期，**对比期失败不影响当前期展示**，只降级为 `partial`；
- `generatedAt` 由调用方注入，缺省取查询发起时刻，保证同参数可复现。

**`src/pages/`** — 页面编排层。

| 文件 | 职责 |
| --- | --- |
| `DashboardPage.tsx` | 取数链路验证视图：`FilterBar` -> `useSupplierMetrics` -> 状态条 + 快照头部 + KPI/漏斗/错误分布/趋势/数据源明细 |

页面层同样受 §3 规范三约束：不出现业务数字字面量，
`[演示数据]` 只能由 `<DemoDataTag origin={snapshot.origin} />` 渲染
（ESLint 已对 `src/components/**` 与 `src/pages/**` 的字面量做强制拦截）。

---

## 3. 硬规范

以下三条为**不可协商**的约束，Code Review 时按此逐条检查。

### 规范一：所有数值计算必须通过 TypeScript 函数确定性计算

任何出现在看板或报告上的数字，都必须由 `src/utils/` 下的纯函数算出，
相同输入必得相同输出。**严禁让 AI / LLM 参与任何数值计算、汇总、打分或结论数字的生成。**

AI 可以参与的位置：仅"措辞润色"与"改进建议的自然语言表达"，
且必须在数字已由 utils 算好之后进行，输出中不得新增或改写任何数字。
当前实现里连结论与行动建议都是确定性规则生成的
（`utils/report/verdict.ts`、`utils/report/actions.ts`），这是刻意选择：
报告要能对外复盘、被质疑时可自证，就不能含不可复现的成分。

禁止项：

- `Math.random()` —— 演示数据必须走 `createSeededRandom` 的种子 LCG；
- 依赖"当前时间"的计算 —— 时间一律由入参传入，便于快照测试与报告复现；
- 依赖对象遍历顺序的隐式假设 —— 需要有序处必须显式 `sort`；
- 组件内的即时算术（见规范三）。

除法必须走 `safeDivide`：分母为 0 或缺失时返回 `null`，由 UI 渲染为
`NO_DATA_TEXT`（`—`），**绝不退化成 0 或 100%**。

### 规范二：每个核心指标必须附带 `metricDefinition`（口径说明）

数字脱离口径没有意义。`MetricValue.definition` 是**必填字段**，不是可选项；
任何指标在展示前都必须携带完整口径。

`MetricDefinition` 契约（`src/types/metrics.ts`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` / `code` / `domain` / `kind` / `direction` / `unit` | 是 | 基本标识 |
| `formula` | 是 | 人类可读计算公式 |
| `numerator` / `denominator` | 比率型必填 | 分子分母各自的口径 |
| `scope` | 是 | 统计范围与时间归属规则 |
| `exclusions` | 建议 | 排除项（压测流量、内部拨测、已作废会话等） |
| `source` | 是 | 源系统 / MCP 工具标识 |
| `version` | 是 | 口径版本号 |
| `thresholds` | 建议 | `healthy` / `watch` / `risk` 三边界 + `minSample` |
| `caveats` | 建议 | 已知口径局限（如"质量系统 T+1 同步"） |

落地要求：

- 口径的**唯一来源**是 `src/adapters/metricDefinitions.ts`，通过
  `getMetricDefinition(id)` 获取。该函数在指标未登记时**直接抛错**，
  不返回兜底对象 —— 宁可崩溃也不产出口径不明的数字。
- 新增指标必须同时改三处，缺一处编译不通过：
  `MetricId` 联合类型 -> `METRIC_DEFINITIONS` 注册表 -> `METRIC_EXTRACTORS` 抽取器。
- 报告章节必须声明 `referencedDefinitions`，导出时合并为**附录 A（指标口径说明）**。
  该附录默认导出：这是报告被质疑时可自证的关键。
- 跨口径版本的数值不可直接比较，报告必须显式声明本次依据的口径版本
  （`meta.origin.schemaVersion`）。

### 规范三：严格区分演示数据与真实数据，禁止在组件内写死业务数字

**3a. 演示数据必须显式标注 `[演示数据]`**

- 标注字面量的**唯一来源**是 `src/adapters/demo.ts` 的 `DEMO_DATA_TAG`。
  禁止在任何组件、报告模板、Markdown 字符串里散写 `"[演示数据]"` 字面量。
- 判定是否演示数据一律走 `isDemoOrigin(origin)`，**不要比较字符串**。
- UI 中标记的唯一渲染处是 `<DemoDataTag />`（样式类 `.demo-data-tag`，
  颜色令牌 `--color-demo-flag`），组件不得自行拼样式。
- 来源合并规则（`mergeOrigins`）：全为真实 -> `real`；含演示 -> `demo`；
  真实与演示并存 -> `mixed`。**只要含演示成分，就必须标注。**
- 报告层：`meta.containsDemoData` 为 true 时，标题、封面水印、
  每个受影响章节标题都必须带标记，且 `externalAudience` 选项**不得**隐藏该水印
  （对应 `forceDemoWatermark` 语义）。
- 降级必须可见：真实源不可用时 registry 回落到 `mock_local`，
  整体 `provenance` 随之变为 `demo` / `mixed`，UI 与报告都要显式呈现，
  **不允许静默降级**。

**3b. 组件内禁止写死业务数字**

- 组件只能渲染 props 传入的模型，不得自行计算比率、环比、占比、排名、得分。
- 禁止在组件内出现：业务目标值（如"合格率目标 98%"）、阈值、权重、
  供应商名称/编码样例、金额、日期常量。这些一律来自 `metricDefinitions`（口径）、
  `SupplierQuery`（入参）或数据源。
- 展示文案直接用 `metric.displayValue`（由 `utils/format` 生成），不得二次拼装数字。
- 时间窗口预设（"最近 30 天"等）由 `utils/time.createWindowFromPreset` 生成，
  组件内不写字面日期。
- 允许的组件内常量：纯视觉属性（高度、列宽、图标、颜色令牌名、
  `maxRows` 之类的展示上限）。

---

## 4. 指标目录

共 17 个单指标，分 5 个域。域权重用于健康度加权打分（`DOMAIN_META`）：

| 域 | 中文名 | 权重 | 指标 |
| --- | --- | --- | --- |
| `quality` | 报价质量 | 0.30 | 供应商准确率 `search_accuracy_rate`、查价失败率 `search_fail_rate`\*、报价不准事件数 `inaccuracy_event_count`\* |
| `conversion` | 链路转化 | 0.30 | 查价量 `search_request_count`\*、有效有房率 `valid_availability_rate`、验价一致率 `price_verify_match_rate`、下单请求率 `order_request_rate`\*、下单成功率 `order_success_rate`、端到端转化率 `end_to_end_conversion_rate`、TTV 总成交额 `ttv_total_amount`\*†、订单数 `order_count`\*†、LOS 平均入住天数 `los_avg_nights`\*†、Lead Time 平均预订提前期 `leadtime_avg_days`\*† |
| `performance` | 响应性能 | 0.20 | P95 响应耗时 `p95_response_ms`、缓存命中率 `cache_hit_rate`\*† |
| `service` | 失败归属 | 0.10 | 供应商侧失败占比 `supplier_side_fail_share`\* |
| `risk` | 待排查风险 | 0.10 | 待排查占比 `pending_investigation_share`\* |

\* 标记的是 `scored: false` 的**诊断型指标**：它们描述"规模"或"归属结构"，
不是"好坏"，因此不参与健康度打分，也不进入 `topIssues`（由 `isScoredMetric` 统一过滤）。
若把它们计入打分，查价量大的供应商会被系统性低估。

† 标记的是**数据源未接线的占位指标**（2026.12.1 起）：依赖 `order_request` /
`cache_stat` 明细，当前无任何已接通源产出这些 kind，按覆盖度机制自然降级为
`no_data`（展示 `—`），禁止用 0 或估算兜底。

### 4.0 展示分组（技术指标 80% / 业务表现 20%）

看板与报告的指标展示按 `METRIC_GROUPS` 分两组组织（`GROUP_META`）：

- **技术指标**（展示权重 80%）：描述供应商接口本身好坏——准确率、失败率、
  缓存命中率、耗时、不准事件与归属结构；
- **业务表现**（展示权重 20%）：描述合作体量与客单结构——TTV、订单数、
  LOS、Lead Time、下单转化类指标。

约束：`displayWeight` 只是展示叙事，**不得被 `utils/scoring` 引用**；
综合健康度仍按上表五维权重计算。分组归属在快照层盖章
（`KpiCardModel.group`），渲染层只筛选不归类。两处口径并存时，
页面需保留"综合健康度仍按五维权重计算"的提示，避免误读。

派生模型（非单指标，但同样必须带口径）：`funnel`（全链路转化漏斗）、
`healthScore`（综合健康度）、`errorDistribution`（失败与不准原因分布）。

健康度打分链路：`scoreMetric` 把单指标归一化到 0-100 ->
`computeDomainScore` 域内加权 -> `computeHealthScore` 按域权重加权求总分。

- 等级边界 `SCORE_LEVEL_BOUNDS`：>=90 健康 / >=75 关注 / >=60 风险 / <60 严重。
- 报告结论边界 `VERDICT_BOUNDS` 比等级更保守（对外复盘用）。
- 无数据的域不计入分母，也不按 0 分计入：缺数据会让样本变小，但不会拉低分数。
- 样本量低于 `definition.thresholds.minSample` 时该指标降级为 `no_data`，
  **不用小样本得出极端结论**（例如 3 次查价里错 1 次就报 66.7% 准确率）。

### 4.1 全链路转化漏斗

阶段顺序固定，实现见 `utils/aggregate.computeFunnel`：

| # | `key` | 阶段名 | 命中条件 |
| --- | --- | --- | --- |
| 1 | `search_request` | 查价请求 | `kind === "search_request"` |
| 2 | `valid_availability` | 有效有房返回 | 查价请求且 `dimensions.hasAvailability === "Y"` |
| 3 | `price_verify_request` | 验价请求 | `kind === "price_verify"` |
| 4 | `price_verify_matched` | 验价通过 | 验价且 `dimensions.matched === "Y"` |
| 5 | `order_request` | 下单请求 | `kind === "order_request"` |
| 6 | `order_success` | 下单成功 | 下单请求且 `dimensions.success === "Y"` |

每个阶段带两个转化率（**小数**，非百分数）：`rateFromFirst`（相对首阶段）与
`rateFromPrevious`（相对上一阶段）。漏斗只呈现结构性流失，不用于给单方定责；
阶段间流失明细进 `dropoffs`，供报告的"卡点分析"引用。

口径约束：跨阶段不是严格的子集关系（用户可能跳过验价直接下单，或一次查价触发多次验价），
因此**不假设各阶段计数单调递减**，只保证比率由 `safeDivide` 按上表分子分母计算，
分母为 0 时返回 `null` 渲染为 `—`。任何"流失率 = 100% - 转化率"的表述都必须回落到
实际计数差，不得凭直觉补数。

### 4.2 失败与不准原因分布

实现见 `utils/aggregate.computeErrorDistribution`：

- **分组键为 `阶段::错误码`**（`${stage}::${code}`）。同一错误码在不同阶段含义不同
  （超时既可能发生在查价也可能发生在验价），合并会掩盖真实卡点位置。
- 阶段枚举 `FailureStage`：`search` / `price_verify` / `order`；
  归属方 `OwnershipParty`：`supplier`（供应商侧）/ `platform`（我方侧）/ `pending`（待排查）。
  非法枚举值一律丢弃而不是猜测归类。
- `affectedSessions` 按 `sessionRef`（缺失时回落 `refNo`）去重计数：
  同一会话链路内的同类事件只算 1 次，否则重试风暴会把影响面虚高。
- `avgResolutionHours` 取该组 `fields.hours` 的均值，无样本时为 `null`。
- **帕累托**：按次数降序（次数相同按 `code`、`stage` 字典序，保证确定性），
  累计占比首次达到 `PARETO_THRESHOLD`（0.8）的分类数量记为 `paretoCutCount`，
  报告中的"主要成因 ★"只标这部分。
- 占比一律用 `round(safeDivide(...), 4)`；各行 `share` 之和允许因四舍五入与 1 有微小偏差，
  但**不得超过容差**，测试对此有断言。

---

## 5. 演示数据规则

| 项 | 规则 |
| --- | --- |
| 生成方式 | `demoData.ts` 的种子 LCG（`createSeededRandom` / `hashSeed`），**同种子必得同结果**，可用于快照测试 |
| 触发条件 | `VITE_DEMO_MODE=true`，或真实源 `probe()` 失败后 registry 自动降级 |
| 来源标记 | `createDemoOrigin()`，`provenance: "demo"`，`sourceId: "mock_local"` |
| 标注义务 | 见规范三：UI 用 `<DemoDataTag />`，报告封面 + 标题 + 受影响章节全部标注 |
| 水印文案 | `DEMO_WATERMARK_TEXT`，明确写出"数字不具备业务效力，不可用于对外结论" |
| 禁止事项 | 演示数据不得混入未标注的真实数据展示；不得用于对外结论；不得写入生产报告归档 |

**演示供应商花名册**（`demoData.ts` 的 `DEMO_SUPPLIERS`）：名称一律脱敏为
"演示供应商 X（脱敏）"，不出现真实酒店或渠道商名称。

| 供应商编码 | `persona` | 画像 | 典型特征（用于联调时肉眼区分） |
| --- | --- | --- | --- |
| `HTL-1001` | `normal` | 链路平稳型 | 各环节通过率均衡，作为基线对照 |
| `HTL-2002` | `verify_intercept_high` | 验价拦截偏高型 | 验价一致率明显低于基线，漏斗在"验价通过"处收窄 |
| `HTL-3003` | `latency_spike` | 耗时抖动型 | P95 响应耗时高于基线且分时段抖动明显 |
| `HTL-9009` | —— | 窗口内无数据 | 返回空记录集，用于验证 `empty_result` -> 空状态链路 |

未登记的编码不会报错：`resolveDemoPersona` 用 `hashSeed(编码)` 稳定映射到某个画像，
因此同一个陌生编码在多次运行中表现一致。`HTL-9009` 是唯一的空数据编码，
`resolveDemoPersona` 对它返回 `null`，直接产出空记录集。

种子构成：

```ts
hashSeed(`${supplierCode}|${window.start}|${window.end}`)
```

换窗口即换种子，但同编码同窗口必得同一份数据 —— 这是快照测试与报告复现的前提。

---

## 6. 接线新数据源

以接入一个新的 MCP 源为例，按序完成：

1. **登记源 ID**：在 `src/types/mcp.ts` 的 `McpSourceId` 联合类型加一项。
2. **写字段映射**：在 `src/adapters/fieldMappings.ts` 新增 `FieldMapping`，
   声明源字段名 -> `NormalizedFields`、日期字段与格式、单位换算、枚举映射。
3. **实现 adapter**：新建 `src/adapters/xxxAdapter.ts`，实现 `SupplierDataAdapter`
   接口（`descriptor` / `probe()` / `fetch()`）。
   - `fetch()` 内只做取数与归一化（调 `normalizeRecords`），**不做任何聚合计算**；
   - 每次字段级修正都要记入 `cleanups`，供报告溯源附录使用；
   - 失败一律返回 `Result` 的 `{ ok: false, error }`，不抛异常。
4. **注册路由**：在 `src/adapters/registry.ts` 的 `DOMAIN_SOURCE_ORDER` 里把新源插到
   对应域的优先级序列中（越靠前优先级越高），并在 `createAdapterRegistry` 里实例化；
   必要时更新 `PRIMARY_SOURCES`（冲突采信顺序）。
5. **对齐口径**：确认新源字段能支撑 `METRIC_DEFINITIONS` 中已有的
   `numerator` / `denominator` / `scope` 定义。
   **若口径不同，改 `version` 并写 `caveats`，不要静默改公式** ——
   否则历史报告与新报告不可比。
6. **验证**：`npm run typecheck` 通过后，用同一供应商编码 + 同一窗口分别跑新源与
   `mock_local`，核对报告溯源附录中的 `received` / `accepted` / `rejected` / `conflicts`。

跨源冲突由 `detectConflicts` 按 `PRIMARY_SOURCES` 顺序采信，明细记入
`AdaptedDataset.conflicts`，并在报告附录 B 中列出（单据号、字段、各源取值、
采信值、采信规则）。**冲突不得静默解决。**

---

## 7. 报告导出

《供应商体检报告》共 11 个章节，按 `order` 排序：

| order | 章节 ID | 标题 | 说明 |
| --- | --- | --- | --- |
| 10 | `cover` | 封面 | 供应商、窗口、结论、总分；Markdown / HTML 中并入文档头 |
| 20 | `executive_summary` | 一、结论摘要 | 主要表现 / 主要风险 / 数据局限，每条结论都带数字依据 |
| 30 | `health_score` | 二、综合健康度 | 维度得分表 + 雷达数据 + 主要扣分项 |
| 40 | `kpi_overview` | 三、核心指标概览 | KPI 卡片表 + 全部指标明细（含口径版本列） |
| 50 | `conversion_funnel` | 四、全链路转化漏斗 | 阶段转化表（阶段 / 数量 / 相对首阶段 / 环节转化率）+ 主要卡点 |
| 60 | `trend_analysis` | 五、趋势分析 | 按粒度的周期数值表 + 拐点说明 |
| 70 | `error_distribution` | 六、失败与不准原因分布 | 帕累托表，列为「阶段 \| 原因分类 \| 次数 \| 占比 \| 累计占比 \| 影响会话 \| 平均处置(小时) \| 归属方」，主因标 ★ |
| 80 | `risk_and_collaboration` | 七、风险与协同诊断 | 风险条目（含等级与数据依据）+ 失败归属诊断（供应商侧 / 我方侧 / 待排查占比） |
| 90 | `improvement_actions` | 八、改进行动建议 | 编号 / 优先级 / 行动 / 目标 / 负责方 / 期限 + 生成规则说明 |
| 100 | `metric_definitions_appendix` | 附录 A、指标口径说明 | **默认导出**，含"跨口径版本不可比"的声明 |
| 110 | `data_provenance_appendix` | 附录 B、数据来源与清洗记录 | 数据源状态、清洗记录、跨源冲突、数据缺口；对外默认关闭 |

第六章与第八章是**双方协同**章节，措辞上只描述归属结构，不做单方定责：
`ownershipParty` 的三个取值（供应商侧 / 我方侧 / 待排查）都要出现在报告里，
其中"待排查"占比偏高时本身就是风险项，必须显式列出而不是被折叠进任一方。

**报告层零计算**：所有数字直接取自 `SupplierMetricSnapshot`，
报告层只做选择、排序、结构组装与措辞映射。

**可复现性**：`meta` 必须完整记录报告编号（`SHC-{编码}-{起}-{止}`）、查询参数、
窗口口径、口径版本、模板版本、生成时间与生成人。
同一查询重复执行应得到可覆盖式复现的同一份报告。

导出格式（统一入口 `utils/report.exportReport(report, options)`）：

| `format` | 行为 | 产物 |
| --- | --- | --- |
| `markdown` | 渲染 Markdown 并触发浏览器下载 | `.md` 文本 |
| `pdf` | 渲染自带打印样式的独立 HTML，注入隐藏 iframe，调 `window.print()` | 用户在打印对话框选"另存为 PDF" |
| `print_html` | 渲染同一份 HTML 并下载 | `.html`，便于归档或换机器打印 |

PDF 走浏览器打印视图而非前端生成二进制，理由：分页、字体、页边距由浏览器统一处理，
跨平台稳定；不引入体积可观的 PDF 库；打印内容本身就是可归档、可核对的 HTML。

打印分页规则在 `src/index.css` 的 `@media print` 与打印视图内联样式中：
附录 `break-before: page`，表格与图表 `break-inside: avoid`，图表容器 `min-height` 防压缩。

导出选项：`externalAudience`（对外版本，隐藏内部负责人、密级、溯源附录）、
`includeDefinitionsAppendix`（默认 true）、`includeProvenanceAppendix`（默认 false）、
`pageSize`、`forceDemoWatermark`。

文件名规则：`{供应商编码}_供应商体检报告_{起}_{止}.{ext}`（`buildReportFileName`）。

**HTML 转义**：报告字段（供应商名称、错误分类、责任归属等）来自外部数据源，
渲染为 HTML 时必须经 `escapeHtml` 转义，防注入。

---

## 8. 工程约定

- **路径别名**：一律用 `@/`，不写多级相对路径（同目录内 `./` 除外）。
- **类型导入**：类型一律 `import type { ... } from "@/types"`
  （`verbatimModuleSyntax` 已开启）。
- **可辨识联合**：`ReportSection<TId>` 以字面量 `id` 为判别字段，
  渲染与导出层用 `switch (section.id)` 收窄 payload，**禁止 `as` 断言绕过类型检查**。
  `ExpectSectionMapExhaustive` 保证 `ReportSectionId` 与 `ReportSectionPayloadMap`
  不会各自漂移。新增章节时两处必须同时补齐，否则编译不通过。
- **导出格式穷尽**：`exportReport` 的 `switch` 以 `never` 收尾，
  新增 `ReportFormat` 而忘记处理时编译期即报错。
- **颜色**：只在 `src/index.css` 的 `@theme` 定义，组件内禁止裸十六进制色值。
  图表需要色值时用 `utils/format` 导出的 `HEALTH_COLORS`（与令牌同源）。
- **无数据**：统一渲染 `NO_DATA_TEXT`（`—`），与 0 严格区分。
- **错误处理**：适配层返回 `Result<T, AdapterError>`，不用异常表达业务态；
  `partial` 状态必须把失败的数据源显式呈现，不允许把缺失当 0。
- **注释**：只在非自明处写，用中文；解释"为什么"而非复述代码。
- **提交前**：`npm run typecheck`、`npm run lint`、`npm run test` 全绿。
- **版本基准与里程碑提交**：仓库默认分支为 `main`，作为回滚基准。
  **每完成一个独立功能阶段（例如接通一个新数据源、完成一次视觉改造、
  修完一类缺陷），且 `lint / test / build` 全绿后，主动执行一次 `git commit`
  保存里程碑**，不要攒一大批改动再一次性提交。
  - 提交信息用 Conventional Commits：`feat:` / `fix:` / `refactor:` /
    `style:` / `test:` / `chore:` / `docs:`，首行 ≤ 72 字符，说清"改了什么、为什么"；
  - 一次提交只做一件事：视觉改造不与取数逻辑修复混在同一提交里，
    这样出问题时能按阶段精确回滚；
  - **提交前必须 `git status` + `git diff --cached` 自查**，确认没有把
    `.env.local`、Bearer Token、公司内网域名或大体积临时产物
    （截图 / 控制台日志 / `dist`）带进暂存区；
  - 敏感配置只允许存在于 `.env.local`（已 gitignore）。仓库内需要示例时用
    `.env.example`，且**只留变量名与非敏感默认值**；
    `vite.config.ts` 等入库代码不得硬编码内网地址作为默认值，
    未配置时应显式报错而不是发往编造地址。

### 视觉规范：Dida 品牌对齐

令牌提取自公司官网 `https://www.dida.com/zh` 的页面与样式表
（`.playwright-cli/dida_zh.html`、`dida_shared.css` 为抓取存档），
全部落在 `src/index.css` 的 `@theme`，组件只引用语义类名。

- **色彩角色分工**（三色各司其职，禁止混用）：
  - 品牌品红 `--color-brand-*`（官网 logo `#E51446` / `--red: #DC2450`）：
    仅用于品牌标识、顶部栏底线与品牌强调，不用于数据与操作态；
  - 交互天蓝 `--color-action-*`（官网按钮 `--sky-blue: #3AB5E6`、
    悬停 `#31A1CE`）：主按钮、焦点环、选中态、折线与漏斗图表色族；
  - 深海军蓝 `--color-navy-900`（官网 `--dark-blue-background: #000846`）：
    仅顶部品牌栏底色。
- **状态色**与官网语义色同源：成功 `#089754`、注意 `#B58900`、
  风险 `#DC6803`、严重 `#D92D20`、无数据 `#98A2B3`；
  `utils/format` 的 `HEALTH_COLORS` 与令牌保持同值。
- **中性色**采用官网正文灰阶（Untitled UI 系）：正文 `#101828`、
  次级 `#475467`、三级 `#667085`、边框 `#E4E7EC` / `#D0D5DD`、
  浅底 `#F9FAFB` / `#F2F4F7`。
- **字体**：正文 `Poppins`（官网 `font-family: Poppins CUSTOM, Arial`），
  回退 `Segoe UI / Microsoft YaHei / PingFang SC`；数值一律 `tabular-nums`。
- **圆角**：卡片 `8px`、控件 `5px`、按钮与徽章为胶囊形
  （`--radius-pill: 999px`，对应官网 `border-radius: 10vw / 100vw`）。
- **按钮**：统一走 `.btn-primary` / `.btn-secondary` 组件类
  （定义在 `index.css`），不在组件里重复拼按钮样式。
- **图表色族**：折线序列用 `chartTheme.seriesColor`（天蓝深浅阶），
  漏斗用 `funnelStageColors`（海军蓝到天蓝浅阶六级渐变），
  浅色阶段标签自动切换深色文字（`isLightColor`）。
- **克制原则**：官网的营销留白与宣传横幅不进入分析后台；
  工具页保持高信息密度，品牌色只出现在标识与必要强调处。

常用命令：

```bash
npm run dev          # 开发服务器
npm run build        # 类型检查 + 生产构建
npm run typecheck    # 仅类型检查
npm run lint         # ESLint
npm run test         # Vitest（纯函数与确定性产物）
npm run format       # Prettier
```

---

## 9. 下一阶段

### 9.1 已完成：取数链路贯通

`查询入参 -> Mock 适配器 -> 确定性聚合 -> 统一报告数据结构` 这条链路已打通：

- `src/hooks/useSupplierMetrics.ts`：以 `useState` 持有 `SupplierQuery`，
  参数变化后触发 `loadSupplierSnapshot`，用自增序列号丢弃过期响应；
  对外暴露 `state`（`status` / `snapshot` / `errors` / `sources` / `isEmpty` / `dataset`）。
- `src/components/filter/FilterBar.tsx`：供应商选择、时间窗口预设与自定义区间、
  对比周期模式、时区，全部产出 `SupplierQuery` 而非自由字符串。
- `src/pages/DashboardPage.tsx`：接通 `idle / loading / error / empty_result / partial / success`
  六态，当前以表格形态呈现 KPI、漏斗、错误分布与报告口径列，
  可视化组件仍为 `ComponentScaffold` 占位。
- 测试：`src/utils/pipeline.test.ts`（15 项）+ `src/utils/report/report.smoke.test.ts`（12 项），
  覆盖画像差异、漏斗结构、错误分布占比与归属、`scored: false` 排除、对比期一致性、
  同输入同输出复现、P95 最近秩确定性、时区与空数据链路。

### 9.2 待办

按依赖顺序推进，每步都不得违反 §3 的三条硬规范：

1. 用 ECharts 填充 `KpiCard` / `FunnelChart` / `TrendChart` / `ErrorDistributionTable`
   （props 契约与模型已就绪，组件内**只做渲染，不做算术**）。
2. 健康度雷达图（`toRadarData` 已产出数据）+ 维度下钻。
3. `ReportPreview` 章节勾选与 `exportReport` 导出交互（Markdown / PDF 打印视图）。
4. 接入真实 Qwen MCP（按 §6 流程），关闭 `VITE_DEMO_MODE`，核对溯源附录。
   - **进度（2026.11.2）**：第 1 个真实源 ss_tool 已按 §6 完成接线（`ss_rate_accuracy`，
   quality/service 域）。该源只提供验价不准事件明细：`inaccuracy_event_count`、
   归属占比与错误分布已有真实数据来源；准确率绝对值、转化率、P95 耗时该源不提供，
   保持 `no_data` 安全降级，分母待第二阶段接入 `sql_query` 准确率概览模板补齐。
   接线开关：`createAdapterRegistry({ ss: { endpoint, transport }, mockFallback: false })`，
   `endpoint` 来自 `VITE_MCP_SS_ENDPOINT`；供应商编码需为 ss_tool 数字 SupplierID
   （或通过 `supplierIdByCode` 显式映射），否则返回 `supplier_not_found` 并降级。
5. 补充快照测试：固定种子演示数据 -> 固定 `SupplierMetricSnapshot` -> 固定报告文本，
   把口径变更变成"必须显式确认的 diff"。
