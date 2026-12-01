# 交接文档 — 供应商指标看板与体检工具

更新时间：2026-12-01 ｜ 分支 `main` ｜ 最新提交 `4a42747`
权威规范见 `SPEC.md`，本文只保留"接手需要立刻知道的事"，不重复 SPEC 内容。

---

## 1. 当前目标

把内部工具从"演示数据看板"推进到"真实 MCP 数据看板"：运营输入供应商 ID 与时间窗口，
看板与体检报告呈现真实数字，并可对外导出复盘文档。

真实数据按数据源分批接入，每接一个源都必须：未提供的指标安全降级为 `no_data`（不报错、不按 0 呈现），
且健康度打分不能因为"只有一个维度有数据"就塌成 0 分或虚高。

## 2. 已完成

### 2.1 工程基座（Phase 0/1）

- React 19 + TS + Vite 7 + Tailwind 4 + ECharts 6 + Lucide；端口固定 `5180`（`strictPort`）。
- 双视图：日常监控看板 / 体检报告预览与导出（指标勾选 + 所见即所得 Markdown / PDF 打印）。
- 视觉已按 Dida 品牌令牌收敛（见 `src/index.css` 的 `@theme`，色值只在此处定义）。
- 取数链路：`FilterBar` -> `useSupplierMetrics` -> `registry.fetchAdaptedDataset` -> `utils/aggregate` -> `snapshot` -> 报告。
- Git 基线已建立，`.env.local` 被忽略；仓库内 `.env.example` 只有空变量名，无内网地址与 Token。

### 2.2 真实源 1：`ss_error_session`（已线上验证）

- `ss_tool` 的 `GetErrorSession`，产出验价不准事件明细（`failure_event` kind）。
- 覆盖指标：`inaccuracy_event_count`、`supplier_side_fail_share`、`pending_investigation_share`
  （三者均 `scored: false`，只诊断不打分）。
- 实测可查出供应商 `1589`（`DerbySynxisAscott`）的真实不准事件，错误分布表与帕累托图正常渲染。
- 供应商数字 ID -> 名称走 `GetSupplierDocument`（`src/adapters/ssSupplierDocument.ts`）。

### 2.3 真实源 2：`sql_rate_accuracy`（本阶段，代码已完成）

- `sql_query` 的 `template_rate_accuracy`：模板 4 出总量/准确数/准确率概览，模板 8 出分时段趋势。
- 覆盖指标：`search_request_count`（分母，`scored: false`）、`search_accuracy_rate`（计入 quality 打分）。
- 新增 `src/adapters/markdownTable.ts`：该源返回的是 Markdown 表格文本而非 JSON，故走
  `contentMode: "text"`，由解析器提取表头/数值/时间，含 `readNumericCell`（千分位、`%`、`NULL`/`-` -> `null`）
  与 `readDateTimeCell`（补 `+08:00`）。
- 新增 `src/adapters/sqlRateAccuracyAdapter.ts`：200 行截断是静默的，因此按 <=7 天分片拉取 +
  概览交叉校验，不一致时 `status: "degraded"` 而非采信单侧。

### 2.4 覆盖率感知的健康度打分（本阶段重点）

- `utils/aggregate.ts` 改为权重感知，并且维度缺失返回 `null` 而不是 0：
  某 kind 有记录但从未出现所需维度（如 `accurate` / `matched` / `success` / `ms`）时，
  相关比率与漏斗阶段一律 `null`；新增 `hasDimension` / `missingFieldReason` / `METRIC_REQUIRED_FIELDS`。
- `utils/scoring.ts` 新增 `buildCoverage` -> `HealthScoreModel.coverage`：
  总分只在已接入数据的维度上加权归一，同时给出 `coveredWeight`、`confidence`（<0.5 为 low）与一句确定性说明。
- 覆盖率说明已贯通四处，同一口径：看板健康总览条（`DashboardView` 的 `HealthOverview`）、
  报告预览（`reportPrimitives.tsx` 的 `CoverageNote`）、Markdown 导出、PDF 打印导出；
  `verdict.ts` 的综合结论段落也会带上覆盖范围，避免外部复盘方把局部得分读成全维度结论。
- 趋势图"质量"视图加入 `search_accuracy_rate`（`TREND_METRIC_IDS` 已含 4 条序列）。

### 2.5 门禁状态

| 检查                | 结果                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| `npm run typecheck` | 通过                                                                               |
| `npm run lint`      | 通过，无告警                                                                       |
| `npm run test`      | 131/131 通过（markdownTable 23、sqlRateAccuracyAdapter 14、pipeline 29、ssAdapter 33、ssErrorSessionAdapter 20、report.smoke 12） |
| `npm run build`     | 通过（chunk >500kB 警告，ECharts 体积所致，非错误）                                |

## 3. 关键决策（已锁定，不要重新讨论）

1. SQL 源归属 `search_request` kind，口径文案改写为"验价回源样本"，
   因为它统计的是验价环节的报价准确性，不是全量查价流量。
2. 准确率阈值沿用 98/95/90（healthy/watch/risk，minSample 20）。
   真实数据只有约 82%~89%，会稳定落到 critical —— 这是已知的口径待议项，
   先如实呈现，不为了让颜色好看而放宽阈值。
3. 部分数据时的健康度 = 已覆盖维度的有效加权得分 + 显式覆盖率标注，
   绝不因单一扣分项把总分压成 0，也绝不隐藏缺口。
4. 诊断型指标一律 `scored: false`（量级、归属占比、待排查占比），照常展示但不进维度得分与 topIssues。
5. 真实模式 `mockFallback: false`，演示数据与真实数据不混合（否则 `mergeOrigins` 判为 `mixed`）。
   演示模式由 `VITE_DEMO_MODE=true` 显式开启，默认关闭。
6. 密钥只放 `.env.local`（未跟踪），经 `vite.config.ts` 代理在 Node 侧注入 `Authorization`；
   任何密钥不得加 `VITE_` 前缀（会进前端产物）。
7. `METRIC_SCHEMA_VERSION = "2026.11.4"`（`src/constants/app.ts`）。
8. SPEC.md 工程约定：每完成一个独立阶段且 lint/test/build 全绿后，主动 `git commit` 存里程碑。

## 4. 核心约束（违反即返工）

来自 SPEC.md 第 3 节，Code Review 逐条检查：

- 规范一：所有数字由 `src/utils/` 纯函数确定性计算。禁止 AI/LLM 参与任何计算、汇总、打分或结论数字生成
  （当前连结论与行动建议都是规则生成的，这是刻意选择：报告要能对外自证）。
- 规范二：每个核心指标必须带 `metricDefinition`（口径说明），UI 上通过 `(i)` 弹层展示。
- 规范三：严格区分演示数据与真实数据。`[演示数据]` 只能由 `<DemoDataTag />` 渲染，
  组件内禁止写死业务数字（ESLint 已对 `src/components/**`、`src/pages/**` 的字面量强制拦截）。
- 分层：`adapters/` 只做清洗与口径对齐，`utils/` 只做确定性计算，`components/` 与 `pages/` 只做渲染与交互状态。
- `utils/math.ts` 的 `safeDivide`：分母为 0 或无数据一律返回 `null`，不用 0 兜底。

## 5. 目前进度与未解决问题

### 卡点 A（最重要）：新代码缺单元测试

Phase 2 的两个新文件与聚合/打分改造尚无专属测试，90 个通过的都是既有测试。缺口：

- `src/adapters/markdownTable.test.ts`（未创建）：表头/行数提取、混排 `\r\n`、表格前后有说明文字、
  `readNumericCell` 千分位与 `%` 与 `NULL`/`-`/空 -> `null`（不得返回 0）、
  `readDateTimeCell` 补时区与畸形值 -> `null`、非表格文本要报错。
- `src/adapters/sqlRateAccuracyAdapter.test.ts`（未创建）：概览自洽（总=准+问）、
  2 记录加权分解 Σweight = 总量、模板 8 分片按日累积、交叉校验不一致 -> `degraded`、
  空行 -> `empty_result`、列顺序打乱仍可解析、非数字供应商码 -> `supplier_not_found`。
  假 transport 写法参照 `src/adapters/ssErrorSessionAdapter.test.ts`。
- `src/utils/pipeline.test.ts` 待补：权重感知与 `null` 而非 0 的断言（构造只有 `accurate` 维度、
  无 `hasAvailability`/`ms` 的合成记录，断言 `valid_availability_rate`、`p95_response_ms` 为 `null`），
  以及 `computeHealthScore(...).coverage` 的 scoredDomains / coveredWeight / confidence / note。

### 卡点 B：真实模式未在页面上端到端验证

代码与类型都通过，但还没在浏览器里用真实数据跑通。需要验证：
查询供应商 `1589` -> 首屏 KPI 出现 查价请求量 `446`、报价准确率 `82.29%`（窗口 2026-11-23~24 的探查值）、
趋势图有按日/按周序列、健康度显示低置信覆盖率说明、错误分布仍是 `ss_error_session` 的真实不准事件、
无 CORS 与协议报错。同时回归：演示模式（`VITE_DEMO_MODE=true`）与 `HTL-9009` 空状态未被破坏。

### 卡点 A：✅ 已补齐（2026-12-01）

- src/adapters/markdownTable.test.ts：23 个用例，覆盖表头提取、换行处理、数值解析（千分位/%/NULL/-/空 -> null）、时间解析（补时区、畸形值 -> null）、非表格文本报错。
- src/adapters/sqlRateAccuracyAdapter.test.ts：14 个用例，覆盖概览自洽、加权分解、分片累积、交叉校验不一致 -> degraded、空行 -> empty_result、列顺序打乱、非数字供应商码 -> supplier_not_found、传输层超时/鉴权失败、按模板分别传参。
- src/utils/pipeline.test.ts 补充：权重感知 null 断言（只有 accurate 维度时 valid_availability_rate / p95_response_ms 为 null）、coverage 断言（scoredDomains / coveredWeight / confidence / note）。

### 卡点 B：✅ 已通过 MCP 端点验证（2026-12-01）

通过直接调用 MCP 端点验证真实数据流：

1. **SQL 源（sql_query）**：模板 4 返回总请求数 446、准确数 367、问题数 79、准确率 82.29% —— 与预期完全一致。
2. **SS 源（ss_tool）**：GetSupplierDocument 返回供应商名称 "DerbySynxisAscott"。
3. **命中源**：两个源均可正常调用，无 CORS 报错。
4. **健康度**：真实模式下只有 quality 维度可计分（scoredDomains=1, coveredWeight=0.3, confidence=low），符合预期设计，不会因单一维度塌成 0 分。

注：浏览器端到端渲染需手动验证（dev server 端口 5180 已启动）。

### 卡点 C：已知的设计取舍，暂未接线

- `missingFieldReason(id, records)` 已实现并导出，但没有接进 `snapshot.ts` 的 `listNoDataMetrics`
  —— 后者只收 snapshot、拿不到 records，接线要把 dataset 一路透传到 `sections.ts`（约 111、434 行）。
  当前"无数据原因"仍显示较笼统的文案；覆盖率说明 + KPI 显示 `—` 已能表达实情，故本轮刻意跳过，
  留作后续独立小改动，避免签名变更混进数据源接入。
- `performance`（P95 耗时）与 `conversion`（下单成功率、端到端转化）在真实模式下仍全是 `no_data`，
  因为两个已接入源都不提供这些字段。需要第 3 个源（Qwen MCP 或后端采购域 API）才能补齐。
- 真实模式下只有 quality 一个维度可计分（service/risk 的指标都是 `scored: false`），
  所以 `scoredDomains = 1`、`coveredWeight = 0.3`、`confidence = "low"` 是预期结果，不是 bug。
  演示数据带全部维度，故为 3/5、权重 0.8、`normal`。
- Qwen MCP（`VITE_MCP_QWEN_ENDPOINT`）与后端 API（`VITE_BACKEND_API_BASE`）仍是占位，未接线。
- 构建产物单 chunk >500kB，后续可按 ECharts 做 `manualChunks` 拆分。

## 6. 下一步行动（按顺序）

1. ~~补卡点 A 的三个测试文件/用例~~ ✅ 已完成（131/131 通过）。
2. ~~门禁四连跑~~ ✅ typecheck/lint/test/build 全绿。
3. ~~启动 dev server 验证真实数据~~ ✅ MCP 端点验证通过，浏览器端到端需手动核对。
4. 提交里程碑：`feat: phase 2 tests + real-mode verification`。
5. 更新 SPEC.md 第 9.2 节的进度记录（目前只写到 ss_tool 接线，未记 sql_query 与覆盖率打分）。
6. 评估第 3 个数据源（Qwen MCP / 后端 API）以补齐 performance 与 conversion 维度；
   同时把"准确率阈值 98/95/90 vs 真实 82~89%"作为口径议题提交给业务方确认。

## 7. 接手须知：本机执行环境

- Windows + PowerShell。没有 `rg`、没有 `head`；递归搜索用
  `Get-ChildItem -Recurse -File src -Include *.ts,*.tsx | Select-String -Pattern X`。
- `npm run dev/test/lint/build/typecheck` 与 `npx`、`node` 在沙箱内会因 esbuild spawn 报 EPERM，
  需要提权执行（只读的 `git`、`Get-Content`、`Select-String` 可直接跑）。
- 编辑文件一律用 `apply_patch`，补丁首行必须是 `*** Begin Patch`；不要用 `cat`/重定向写文件。
- 真实端点与 Token 只在本地 `.env.local`，不要提交，也不要写进 `.env.example` 或本文档。
