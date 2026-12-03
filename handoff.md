# 交接文档 — 供应商指标看板与体检工具

更新时间：2026-12-03 ｜ 分支 `main` ｜ 最新提交 `262d074`
权威规范见 `SPEC.md`。本文只保留"接手需要立刻知道的事"，不复述代码与规范细节。

---

## 1. 当前目标

把内部工具从"演示数据看板"推进到"真实 MCP 数据看板"：运营输入供应商 ID 与时间窗口，
看板与体检报告呈现真实数字，并可对外导出复盘文档。

真实数据按数据源分批接入，每接一个源都必须：未提供的指标安全降级为 `no_data`（不报错、不按 0 呈现），
且健康度打分不能因为"只有一个维度有数据"就塌成 0 分或虚高。

## 2. 基线状态

| 门禁                | 结果                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck` | 通过                                                                                                                              |
| `npm run lint`      | 通过，无告警                                                                                                                      |
| `npm run test`      | 150/150 通过（markdownTable 28、sqlRateAccuracyAdapter 28、pipeline 29、ssAdapter 33、ssErrorSessionAdapter 20、report.smoke 12） |
| `npm run build`     | 通过（chunk >500kB 告警来自 ECharts 体积，非错误）                                                                                |

工程基座：React 19 + TS + Vite 7 + Tailwind 4 + ECharts 6 + Lucide，端口固定 `5180`（`strictPort`）；
双视图（日常看板 / 体检报告预览与导出）；品牌色令牌只在 `src/index.css` 的 `@theme` 定义。
取数链路：`FilterBar` -> `useSupplierMetrics` -> `registry.fetchAdaptedDataset`
-> `utils/aggregate` -> `utils/snapshot` -> 报告。

提交里程碑：`0db0900` 基线 -> `4a42747` sql_query 源 + 覆盖率打分
-> `53a307d` 测试与真实模式验证 -> `b0c6822` 裸 SQL 趋势 + 解析器加固
-> `e41cb1d` 降级信号不再当故障报警 -> `af620b7` 交接文档重写
-> `189b99f` 展示分组重构：技术指标 80% / 业务表现 20%，口径版本 `2026.12.1`
-> `69ee3dc` 供应商准确率口径修正：重命名 + 业务定义 + 不二次加工，口径版本 `2026.12.2`
-> `262d074` 回填上述里程碑哈希（文档）。

**远程仓库**：`origin = https://github.com/ShaojinDeng/Qoder-project.git`（分支 `main`，已建立跟踪）。
首次推送采用非破坏性合并（`--allow-unrelated-histories -X ours`，`46778e8`）：远程原本已有同一产品的
**早期纯 JS 原型** `供应商体检报告/web/*`，已一并保留，与本地 React/TS 新版**暂并存**（旧原型待确认后清理，见第 6 节）。`.env.local` 仍被忽略、未推；`.qoder/` 未跟踪。

### 2.1 已接通数据源

**`ss_error_session`（`ss_tool.GetErrorSession`）**：验价不准事件明细，`failure_event` kind。
供应商数字 ID -> 名称走 `GetSupplierDocument`（`src/adapters/ssSupplierDocument.ts`）。
实测供应商 `1589` = `DerbySynxisAscott`，错误分布表与帕累托图正常渲染。

**`sql_rate_accuracy`（`sql_query`）**：主路径是裸 SQL `query_rate_accuracy`，
一次 `GROUP BY DATE_FORMAT(log_time,'%Y-%m-%d')` 取回整窗口
`| stat_date | total_cnt | accurate_cnt | problem_cnt |`（1589 / 30 天实测 27ms 返回 30 行；
模板路径同等数据要 1 + ⌈天数/7⌉ 次调用、约 2.5s）。
回退路径是模板 4 概览 + 模板 8 按小时趋势，保留理由是裸 SQL 绑定表名列名、
源侧改结构会整体失效，而模板是网关维护的稳定契约；应急开关 `preferBareSql: false` 可强制只走模板。
两条路径共用 `accumulateBucket` / `buildWeightedInputs`，每桶拆成"准确 / 不准"两条加权记录
（Σweight == 总请求数），上层无需知道数据来自哪条路径。

覆盖率感知的健康度打分：`utils/aggregate.ts` 权重感知，维度缺失一律 `null` 而非 0；
`utils/scoring.ts` 的 `buildCoverage` -> `HealthScoreModel.coverage`（`coveredWeight` / `confidence` / 说明）。
覆盖率文案四处同口径贯通：看板 `HealthOverview`、报告 `CoverageNote`、Markdown 导出、PDF 打印导出，
`verdict.ts` 结论段落也带覆盖范围，避免外部复盘方把局部得分读成全维度结论。

### 2.2 指标接通清单（真实模式）

| 指标                          | 源                  | 说明                                                                                                |
| ----------------------------- | ------------------- | --------------------------------------------------------------------------------------------------- |
| `search_request_count`        | `sql_rate_accuracy` | 验价回源样本的请求分母，`scored: false`                                                             |
| `search_accuracy_rate`        | `sql_rate_accuracy` | 供应商准确率：查价与验价一致（`issue_id = 0`）即准确，计入 quality 打分；直接采用源侧口径不二次加工 |
| `search_fail_rate`            | `sql_rate_accuracy` | 与准确率同源互补（和恒为 100%），`scored: false`，不重复扣分                                        |
| 趋势日序列                    | `sql_rate_accuracy` | 查价量级 + 准确率两条日序列                                                                         |
| `inaccuracy_event_count`      | `ss_error_session`  | `scored: false`                                                                                     |
| `supplier_side_fail_share`    | `ss_error_session`  | `scored: false`                                                                                     |
| `pending_investigation_share` | `ss_error_session`  | `scored: false`，当前结构性为 0%                                                                    |

展示分组（2026.12.1 起，见 SPEC.md 第 4.0 节）：看板与报告的 KPI 按
`METRIC_GROUPS` 分**技术指标（80%）/ 业务表现（20%）**两组呈现（四处同口径：
看板 / 报告预览 / Markdown / PDF 打印）；**五维打分权重不变**，
`GROUP_META.displayWeight` 只是展示叙事，不得进 scoring。

新增占位指标（数据源未接线，按 `no_data` 呈现，**禁止用 `0` 兜底**）：
`cache_hit_rate`（依赖 `cache_stat` kind，实测 dws 表无数据）、
`ttv_total_amount`（双确认口径，周期×币种×版本三要素）、`order_count`、
`los_avg_nights`、`leadtime_avg_days`（四个均依赖 `order_request` kind，
等 qwen 订单 MCP 接线后在 `METRIC_EXTRACTORS` 里替换占位提取器即可接真数）。

仍为 `null` + `no_data`（无可靠数据源）：`valid_availability_rate`、
`price_verify_match_rate`、`order_request_rate`、`order_success_rate`、
`end_to_end_conversion_rate`、`p95_response_ms`。
即真实模式下 performance 与 conversion 两个维度全空，需要第 3 个源才能补齐。

> `price_verify_match_rate` 目前**未**接近似替代源。若后续用 `rate_accuracy_supplier` 的准确率近似，
> 必须在 `metricDefinition` 里显式标注"口径为验价回源准确率，非下单前验价一致率"。

> `sql_issue_distribution`（裸 SQL `GROUP BY issue_id` + Polar 字典 label）已设计但**未接线**，
> 它是 `ss_error_session` 的互斥替代：两者都产出 `failure_event`，同时注册会重复计数。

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
6. `search_accuracy_rate` 对外称谓为**供应商准确率**（非"报价准确率"），业务定义：**查价与验价一致即准确、不一致即不准**。
   源侧（sql_query rateaccuracy）给出的准确率即权威口径，聚合层只做分片等价求和（`Σ准确数 / Σ总请求数`，
   因 `total_cnt ≡ accurate_cnt + problem_cnt` 故数值与源侧一致），**不重新判定、不二次加工**。
7. 密钥只放 `.env.local`（未跟踪），经 `vite.config.ts` 代理在 Node 侧注入 `Authorization`；
   任何密钥不得加 `VITE_` 前缀（会进前端产物）。
8. `METRIC_SCHEMA_VERSION` 随口径变更递增（当前 `2026.12.2`，历史见 `src/constants/app.ts` 版本注释）。
9. SPEC.md 工程约定：每完成一个独立阶段且 lint/test/build 全绿后，主动 `git commit` 存里程碑。
10. `adapter_unavailable`（源未接线）是**降级信号不是故障**：`DEGRADATION_ONLY_CODES` 统一过滤，
    不进 `errors`、不进降级横幅、不参与空态判定；对比期失败只让环比值显示"—"，
    不拉低当前期 `status`（`hasFailures` 只看当前期）。

## 4. 核心约束（违反即返工）

来自 SPEC.md 第 3 节：所有数字由 `src/utils/` 纯函数确定性计算（禁止 LLM 参与计算、汇总、打分、
结论生成 —— 连结论与行动建议都是规则生成的，这是刻意选择，报告要能对外自证）；
每个核心指标必须带 `metricDefinition`，UI 用 `(i)` 弹层展示；演示数据与真实数据严格分离
（`[演示数据]` 只能由 `<DemoDataTag />` 渲染，ESLint 已对 `src/components/**`、`src/pages/**`
的字面量强制拦截）；分层为 `adapters/` 清洗对齐、`utils/` 确定性计算、`components/`+`pages/` 渲染；
`utils/math.ts` 的 `safeDivide` 分母为 0 或无数据一律 `null`。

### 4.1 必须记住的坑（`sql_query` / `ss_tool` 实测沉淀）

**协议与传输层**

- `sql_query` 网关对 `notifications/initialized` 回 **404**：transport 必须
  `skipInitializedNotification: true`，否则握手就挂。
- `sql_query` 返回 **Markdown 表格文本**而非 JSON：必须 `contentMode: "text"`，解析交给
  `markdownTable.ts`。`ss_tool` 相反，业务 JSON 以字符串塞在 `text` 里，需二次 `JSON.parse`。
- **MCP Session 会过期**（长时间探查后 `tools/call` 报会话失效）。脚本必须捕获后**重建 Session
  重试一次**，否则卡死在中间状态；`createMcpTransport` 的 `ensureSession` 已按连接复用会话，
  不要每次调用都新建 transport。
- 探查务必**控制窗口 + 复用会话**：一次只查 1~2 天，不要用宽窗口试探（见下条慢查询）。

**取数口径与超时保护**

- 模板结果在 **200 行处静默截断**，且 `共 N 条记录` 同样报 200，**无法自证**。按小时一行时
  只有 <=7 天安全（7×24=168），故模板路径保留 <=7 天分片 +「Σ分片 == 概览总数」交叉校验。
  **裸 SQL 不受 200 行限制**，单窗口上界改由网关慢查询决定：`SQL_MAX_BARE_WINDOW_DAYS = 31`。
  即便如此仍用 `declaredRowCount > rows.length` 自证一次（源侧阈值可能下调）。
- 网关对慢查询直接回 **504**，不给可读错误。客户端超时必须 **< 网关 30s**
  （`SQL_BARE_TIMEOUT_MS = 25000`），先超时才能拿到明确的 `timeout` 并回退模板；
  等网关掐断只会得到难以归因的 504。
- 准确率口径已三路交叉验证：模板 4「准确数」== 裸 SQL `issue_id = 0` 计数 == 含 1001/1002 的计数。
  取更严格的 `issue_id = 0`，以便与模板逐位对齐。
- `log_time` 已是 **Asia/Shanghai 墙上时间**（`max(log_time) ≈ NOW()`，与 `UTC_TIMESTAMP()` 差 8 小时），
  按日 `GROUP BY` 不需要时区换算；解析时给无偏移的时间统一补 `+08:00`。
- **禁止拿内部耗时字段冒充真实供应商往返耗时**：源里的内部处理耗时与"供应商侧往返耗时"
  是两个口径，混用会让 `p95_response_ms` 得出一个看似合理但完全错误的数字。
  宁可保持 `null` + `no_data`。

**解析器（最容易静默错账的地方，`src/adapters/markdownTable.ts`）**

- 时间列存在**非补零**形态：`2026-11-3 8:5:0`、`2026-11-23 0:18:07`。正则若要求 `\d{2}`，
  这些行会静默解析成 `null`，趋势图表现为**凭空断点**而不报错。
- 单元格内容可能含**转义管道** `\|`（实测 `rate_record` 列有 `Hotel: NoAvailableRoom \| RatePlan:…`）。
  裸 `split("|")` 会多切一个单元格、整行右移错位，后面所有数值列读到别的列。切分必须用 `(?<!\\)\|`。
- 列数与表头不一致的行**丢弃并计数**（`mismatchedRowCount`），不要补空字符串：补空等于把错账藏起来。
  调用方据此判 degraded。
- 源已自带时区偏移时（Polar 混用 `…Z` 与 `+08:00`）**不要再补偏移**，否则得到
  `…+08:00+08:00` 这种非法串。

**已知无数据 / 不稳定的写法（禁止写进自动查询链路）**

- `crs_quote_log` 宽窗口聚合 -> 慢查询 / 网关 504。
- `dws_hotel_monitor_search_csh_r_i` 查 2026-11-23/24 -> 无数据。
- `didassnetlog` 查供应商 1589 -> 无数据。
- `am_sql_connections.isDefault` -> 取到错误的连接。

**文档与字典**

- `clarify_rate_accuracy` 里的 IssueType 说明与真实数据**不一致（错位）**，已**禁用**。
  错误分布 label 一律以 Polar `am_channel_issue_dict`（经 `query_appdb_polar`）为准，
  代码内快照见 `fieldMappings.SS_ISSUE_CODE_MAP`。
- `ss_tool.GetErrorSession` 只有"不准事件"**分子**，没有请求分母，单靠它算不出准确率与量级 ——
  这正是引入 `sql_query` 的原因。两个源 `kind` 不同（`failure_event` vs `search_request`），
  **互补而非互斥**。

## 5. 已知取舍与未接线项

- 真实模式只有 quality 一个维度可计分（service/risk 的指标都是 `scored: false`），
  所以 `scoredDomains = 1`、`coveredWeight = 0.3`、`confidence = "low"` 是**预期结果不是 bug**。
  演示数据带全部维度，故为 3/5、权重 0.8、`normal`。
- 准确率阈值 98/95/90 对真实数据（82%~89%）会稳定落到 critical。这是已知的口径待议项，
  先如实呈现，不为了让颜色好看而放宽阈值；需提交业务方确认。
- `missingFieldReason(id, records)` 已实现导出，但未接进 `snapshot.ts` 的 `listNoDataMetrics`
  （后者只收 snapshot、拿不到 records，接线要把 dataset 透传到 `sections.ts`）。
  当前"无数据原因"文案偏笼统，覆盖率说明 + KPI 显示 `—` 已能表达实情，刻意留作独立小改动。
- Qwen MCP（`VITE_MCP_QWEN_ENDPOINT`）与后端 API（`VITE_BACKEND_API_BASE`）仍是占位，未接线。
- 构建产物单 chunk >500kB，后续可对 ECharts 做 `manualChunks` 拆分。

## 6. 当前开局状态（Next Action）

**浏览器端到端验证已完成（2026-12-03）**：真实模式查供应商 1589（11-30~12-02，3 天），
双源命中（ss_error_session + sql_rate_accuracy）：请求 362 / 准确率 92.0% / 不准事件 29，
趋势日序列自洽无断点；健康度 24.9 分、覆盖率文案明确标注 1/5 维度低置信；
错误分布 label 来自字典；无 CORS/MCP 报错、无 adapter_unavailable 误报。
展示分组重构后的回归基准：技术指标组出现查价失败率（≈准确率补数），
业务表现组 6 卡全 `—`，健康度总分与改造前一致。

**后续队列（按序）：**

0. **技术指标口径逐个复核（进行中，明天从这里继续）**：用户已开启"一个个过技术指标口径"的主线。
   - ✅ 已定稿：`search_accuracy_rate` → 供应商准确率（重命名 + 查价验价一致性定义 + 不二次加工，口径 `2026.12.2`，见决策 #6）。
   - ⏭️ 下一个待议：准确率**阈值口径**（决策 #2：98/95/90 会让真实 82%~89% 稳定落 critical/严重，页面如实呈现但不放宽）。需与用户/业务方确认是否重设阈值档位，或改为分档叙事；确认前不动 `metricDefinitions` 阈值。
   - 再过：`search_fail_rate`（互补展示位阈值 healthy≤2/watch≤5/risk≤10）、`price_verify_match_rate`、`p95_response_ms` 等其余技术指标的称谓与口径文案。
     每改一个指标：同步 SPEC.md 指标表 + handoff 接通清单 + 相关注释术语 → 递增 `METRIC_SCHEMA_VERSION` → 跑门禁 → 浏览器真实模式（1589）验证表述与数值 → 按约定 #9 提交里程碑。
1. 接线 `sql_issue_distribution`（裸 SQL `GROUP BY issue_id` + Polar 字典 label），
   作为 `ss_error_session` 的**互斥**替代源。
2. 开启下一个 MCP 接口的只读探查：优先 qwen 订单域（目标是把业务表现组
   从占位转真数：TTV / 订单数 / LOS / Lead Time 共用 `order_request` 明细），
   其次是缓存监控表（`cache_stat`）与 P95 耗时的真实供应商侧口径。
3. 更新 `SPEC.md` 第 9.2 节进度记录（目前只写到 ss_tool 接线，未记 sql_query 与覆盖率打分）。
4. 清理远程旧 JS 原型：确认 `供应商体检报告/web/`（早期 vanilla-JS 版）不再需要后，单独提交删除
   并推送（需用户确认；强推重写历史不在默认方案内）。

## 7. `ss_tool` 只读能力盘点

| 工具                             | 用途                          | 数据形态                            | 已接线                            |
| -------------------------------- | ----------------------------- | ----------------------------------- | --------------------------------- |
| `GetErrorSession`                | 验价不准事件明细              | 平铺明细 + 权威 total，支持分层抽样 | ✅ `ss_error_session`             |
| `GetSupplierDocument`            | 供应商档案（数字 ID -> 名称） | 单对象                              | ✅ `ssSupplierDocument.ts`        |
| `GetRateAccuracyStatisticsAsync` | 准确率聚合统计                | 聚合树（含父子层级）                | ⚠️ `ss_rate_accuracy`，与上者互斥 |

`ss_tool` **不提供**：请求分母、P95 耗时、有房率、验价一致率、下单量与下单成功率、端到端转化。

**潜在重合（已裁决，勿自行丢弃）**

- 错误分布 / 不准归因：`GetErrorSession`（抽样明细可下钻，归属方由不准原因文本按字典关键词推导）
  vs `sql_query` 裸 SQL `GROUP BY issue_id`（全量计数不可下钻，归属方直接读 `issue_id`）。
  两者都产出 `failure_event`，**同时注册会重复计数**，必须互斥。
- 准确率：`GetRateAccuracyStatisticsAsync`（聚合树，含"视为准确"的 1001/1002 归类）
  vs 裸 SQL（`issue_id = 0`）。实测供应商 1589 上两者一致（4224 == 4224），
  但只有 SQL 侧有请求分母，故 `search_accuracy_rate` 采信 `sql_rate_accuracy`（见 `PRIMARY_SOURCES`）。

## 8. 接手须知：本机执行环境

- Windows + PowerShell。没有 `rg`、没有 `head`；递归搜索用
  `Get-ChildItem -Recurse -File src -Include *.ts,*.tsx | Select-String -Pattern X`。
- `npm run dev/test/lint/build/typecheck` 与 `npx`、`node` 在沙箱内会因 esbuild spawn 报 EPERM，
  需要提权执行（只读的 `git`、`Get-Content`、`Select-String` 可直接跑）。
  `git add` / `git commit` 同样需要提权（`.git` 目录只读）。
- 编辑文件一律用 `apply_patch`，补丁首行必须是 `*** Begin Patch`；不要用 `cat`/重定向写文件。
  改完 `handoff.md` 等 Markdown 后跑一次 `npx prettier --write <file>` 保持格式一致。
- 真实端点与 Token 只在本地 `.env.local`（未跟踪），经 `vite.config.ts` 代理在 Node 侧注入
  `Authorization`。不要提交，不要写进 `.env.example` 或本文档，任何密钥不得加 `VITE_` 前缀
  （会进前端产物）。
- 只读探针脚本在 `scripts/`（不纳入 `npm test`，需先起 dev server 走 `/mcp/sql` 代理）：
  `probeSqlRaw.mjs`（裸 SQL 与 Polar `am_channel_issue_dict` 验证，
  `node scripts/probeSqlRaw.mjs [sql|dict]`）、`probeAccuracyCaliber.mjs`（准确率口径三路交叉验证）、
  `probeSql.mjs` / `probeMcp.mjs`（MCP 协议与模板探查，支持 `PROBE_ARGS` / `PROBE_LIMIT`）。
  复用时注意：一次只查 1~2 天窗口，会话过期要重建 Session 再重试（见 4.1）。
