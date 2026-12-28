# REQ-047 Airumo V5 全量对齐与九岗自主经营闭环

- **阶段**：M38 替换 Airumo V5 全量升级
- **状态**：已实现（后端与单测全过，待重启 pnpm dev 后浏览器三视口复验）
- **归属状态域**：`access/control`、`budget/quota`、`goal/goals`、`task/tasks`、`action/actions`、`handover/handoff`、`verdict/review`、`outcome/results`、`posting/ledger`、`proof/evidence`、`experience/memory`、`activation/assembly`
- **对照基准**：`Airumo-V5-20261222`（主线 `0bf26e8` / 实验候选 `a1c39de`）与 [Airumo-20261227 评审文件](../../Airumo-20261227/)

## 1. 背景与目标

基于对 `Airumo-20261227` 四份评审文档与 `dofwd-company` 当前源码的交叉核查，本次升级以**正式替换 Airumo V5** 为首要目标，同时保留现有「直接交办」任务线程体验与 Tahoe Liquid Glass 工作台体系，分 6 个阶段完成：

1. **补齐全部 7 处已核实治理/规则缺口**，并对标 V5 六项阻塞（`P0-03`、`P2-04`、`P1-28`、`P1-29`、`P1-31`、`P4-01` 公开演练 13 项）。
2. **前台显式启用九岗治理**：将 DSH 对话层由「1 总控 + 4 营销专家」升级为「**1 总控（`company-coordinator`）+ 9+1 独立 Subagent Preset（`role-a01` ～ `role-a09`、`role-t01`）**」，全平台入口（含 MCP 工具调用）统一强制校验当前项目在任 `execute`（优先）/`lead` 任职、任期、回避与停派，缺岗直接阻塞绝不代办。
3. **严格意见与正式结论分离**：`A03`（核算）、`A09`（独审/质检）、`T01`（技术）AI Subagent 仅产出结构化意见或修复草案，严禁代批、代过账、代签质检；正式结论一律由具备对应九岗任职与回避资格的真人经 L3 确认卡落库。
4. **打通 S07 / S08 跨轮自主经营引擎（L4–L5）**：将空壳 `revisitWorker` 升级为 PostgreSQL 持久化驱动、重启可恢复、幂等去重的跨轮重评引擎，在授权边界内自动重算产品事实、暂缓新增投放并生成内部取证交接单，对外发布与超预算走「待我处理」L3 确认。
5. **下线旧 IM 写入旁路**：`routes/chat.ts` 仅留只读历史归档查询，写入接口返回 `410 GONE`，移除 `campaign-relay.ts` / `chat-orchestrator.ts` 业务写入旁路。
6. **落地 Airumo V5 SQLite 防双写热切换接管与对账引擎**：验证 `gate.sqlite` + `a/b.sqlite`（`instance`/`epoch`/`rev`/`hash`/`witness`），冻结源库防双写，将有效未结任务与有效任期切为 `dofwd-company` 活跃运行态，缺历史到期依据条目严格执行 `P0-03` 拒造时间并挂起待人工重授权。

## 2. 9+1 独立 DSH Subagent 矩阵

| RoleKey | DSH Preset | 对应岗位 | 绑定职责（`dutyKey`） | 权限边界 |
| --- | --- | --- | --- | --- |
| `role_a01` | `role-a01` | A01 AI 总经理 | `plan` / `product` | 授权内项目取舍、暂停与跨轮复查；超预算/外发提请 L3 真人确认 |
| `role_a02` | `role-a02` | A02 战略与行业研究 | `research` | 竞争变化与反证报告；不得批准产品规格 |
| `role_a03` | `role-a03` | A03 财务与经营分析 | `ledger` | **仅出复算/对账意见（`ledger_opinion`）**；正式过账/调整须真人 L3 确认 |
| `role_a04` | `role-a04` | A04 创意与内容 | `copy` | 全媒介文案/卡片/视频制片；交付不附带发布许可 |
| `role_a05` | `role-a05` | A05 增长与渠道 | `growth` | 观察窗诊断、渠道实验与止损建议；读取完整成稿正文 |
| `role_a06` | `role-a06` | A06 商务拓展 | `business` | 商机交接/拒收/补证；区分意向、成交与到账 |
| `role_a07` | `role-a07` | A07 产品营销 | `position` | 受众定位、卖点与 L2 证据映射；撤证后追溯受影响稿 |
| `role_a08` | `role-a08` | A08 客户成功 | `support` | S08 脱敏反馈三分流（漏报/缺陷/需求）与复验追踪 |
| `role_a09` | `role-a09` | A09 独立审查与质检 | `review` / `quality` | **仅出独审/质检意见**；正式批准/否决/质检签收须真人 L3 确认 |
| `role_t01` | `role-t01` | T01 技术交付（可选） | `technical` | 插件启用后提交修复证据/影响/回退草案；**严禁自检结案** |

## 3. 用户行为与成功指标口径

- **双指标口径分离**：每个项目显式配置 `successMetricMode`：
  - `autonomous_trial_save`（默认，对齐 V5 `pilot.json`）：仅统计具备真实 `productSaveId` 且无人工代办的 `autonomous_save`，表单预约 `lead_reservation` 与 `assisted_save` 绝不计入成功人数或触发倾斜建议。
  - `lead_conversion`（如 `robot-marketing` 留资模板）：独立按留资转化口径评估，另测。
- **`airumo-sandbox` 模板对齐**：3 个项目为 `launch`（`search`/`video`、额 2、目标 2）、`growth`（`search`/`blog`、额 2、目标 2）、`trial`（`social`/`email`、额 2、目标 2），公司总额度 `companyBudgetLimit = 6`。
- **两种入口统一治理**：直接交办任务与目标经营授权（`operating_mandates`）共享项目预算、证据与审查记录。
- **经营总览工作台**：左栏固定入口「经营总览」展示授权卡（目标版本/指标口径/预算占用/已结/未知费用/复查倒计时/暂停接管）、轮次决定时间轴（上一轮 vs 本轮、S07 证据差异、放弃理由、负责团队）、跨岗事项与交接追踪、以及待我决策（L3 闸门）。

## 4. 失败情形与硬约束

- **缺岗/停派/时钟回拨 fail-closed**：`checkDutyAuthority` 遇无有效 `lead`（即使有 `execute`）、多重冲突 `execute`、绑定到期、紧急停派、`clock_degraded` 或 `missing_historical_proof`，一律拒绝执行并返回结构化引导（禁止总控或协调者代办）。
- **P0-03 历史到期依据**：迁移或运行时缺少可信历史到期依据的绑定/记忆，禁止以当前时间伪造有效期，强制置为 `requires_manual_reauth = true` 并暂停派工。
- **P1-28 双入口撤证一致**：`POST /api/enterprises/:enterpriseId/evidence/:itemId/revoke` 与线程确认卡 `evidence_revoke` 统一调用 `revokeEvidenceItemWithCascade`，同时挂起跨项目直接引用与间接引用（定位正文、审批理由）活动、隔离相关 L4 记忆并广播 Redis 事件，且不波及无依赖独立稿。
- **P1-29 跨期查件与迟到凭证防重**：迟到调整按 `(enterprise_id, receipt_source, external_receipt_id)` 幂等防重，同时允许同一原分录保留多笔不同外部凭证补充；停派态仅在 `allow_post_stop_settlement = true` 且针对停派前已发生动作时允许独立核算；未收到真实到账凭证时 `revenue_status` 恒为 `unknown`。
- **P1-31 独审意见单次锁与否决保留**：每次显式选定且新增 `budget_reservation_id` 最多请求 1 次独审意见；改派/停派/结果未知不重发不代批；换审查人不清除 `veto_active`。
- **防旧旁路绕过**：旧 `routes/chat.ts` 所有写入/建房/发消息/发起接力接口统一返回 `410 GONE`（`LEGACY_IM_RETIRED`）。
- **V5 源库保护**：绝对不修改 `Airumo-V5-20261222/` 参考目录；测试一律使用独立临时合成 V5 SQLite 副本；`takeover` 前验证 `gate/witness` 一致性并冻结源库防止新旧双写。

## 5. 验收标准

### 5.1 六项原阻塞等价验收矩阵
- [x] **P0-03（学习资格回读与时钟回拨）**：时钟回拨后标记 `clock_degraded` 并拦截短期/敏感授权；缺失历史到期依据的绑定/记忆拒绝放行且不伪造时间；有效可信长期绑定仍可用（`req047-phase1-governance-blockers.test.js`、`req047-v5-sqlite-takeover.test.js` 通过）。
- [x] **P2-04（存储/Worker 接管等价回归）**：真实 PG + SeaweedFS S3 上覆盖 Worker A/B/C 租约接管、旧 `generation` fencing 拒写、单件重排（`queued`）、急停拦预占（已补 `quota-service.ts` `controlStops` 拦截）、零重复预占与 S3/PG 摘要一致（`req047-p204-storage-takeover.test.js` 通过；另 `m4.test.js` 真 `SIGKILL` 崩溃恢复通过）。
- [x] **P1-28（跨项目直接+间接撤证）**：证据页与线程确认卡双入口统一调用 `revokeEvidenceItemWithCascade`，直接与间接依赖活动全部挂起、记忆全部隔离、无依赖独立稿保持可用（`req047-phase1-governance-blockers.test.js` 通过）。
- [x] **P1-29（跨期查件与迟到凭证）**：同人换任期查原动作重新验权与回避；相同 `externalReceiptId` 幂等只记 1 笔，不同凭证分别留痕；停派后按显式 `allowPostStopSettlement` 核销既有动作；未知收入保持 `unknown`（`req047-phase1-governance-blockers.test.js` 通过）。
- [x] **P1-31（单次独审意见锁）**：显式选择且新增预占最多 1 次请求；改派/停派/未知不重发不代批；换审查人不清除原否决；A03/A09/T01 AI Subagent 调用正式过账/批准接口被拒（`req047-phase1` 与 `req047-phase2` 通过）。
- [x] **P4-01（九岗公开演练 13 项适配）**：标准化隔离评测接口通过公开演练 13 项（含同分钟事件次序），`sealedBankTouched === false`（`req047-p401-public-eval.test.js` 通过）。

### 5.2 八项单条件变更与五次现场交接
- [x] 跨 Worker 重试与 PG `portfolio_revisit_jobs` 去重恢复：重复调度幂等去重、已完成任务重跑返回 `already_terminal`、仅落 1 条下一轮决定（`req047-phase3-s07-s08-autonomous.test.js` 通过）。
- [x] `execute` 席位接替主责与并发预算竞态（`req047-phase1-governance-blockers.test.js`、`m4.test.js` 通过）。
- [x] 产品保存证据替换为仅预约：线索数保留、自主保存为 0、`autonomous_trial_save` 项目不误倾斜，且 `autonomous_save`/`assisted_save` 互斥（`req047-phase1`、`autonomous-operating-rules.test.js` 通过）。
- [x] 商务/A04 拒收与补证、发起方自验拦截、独立核验通过（`req047-phase3-s07-s08-autonomous.test.js` 通过）。
- [x] 三项目竞争最后一份额度（总上限 6）：最多 1 笔获准预占；平局或证据不足保留不动（`req047-phase1`、`autonomous-operating-rules.test.js`、`m4.test.js` 通过）。
- [x] S08 同一句「提交后找不到简报」三分流：统计漏报不制造假提交、产品缺陷插件停用保持 `awaiting_intake`、需求转 A01 `product` 主责（`req047-phase3-s07-s08-autonomous.test.js` 通过）。
- [x] S07 甲/乙两窗复算（30%→16%、60%→40%、50%→40%）与三组辛普森悖论分解 + 代办超预期 + 零分母/未结束窗口全部准确（`autonomous-operating-rules.test.js` 通过）。
- [x] V5 SQLite 临时副本 `dry-run` → `takeover`：校验 `gate/witness`、源库冻结（`frozen=1`）防双写、PG+S3 对账报告 0 差异、P0-03 缺证绑定与记忆挂起隔离（`req047-v5-sqlite-takeover.test.js` 通过；`pnpm --filter @dofwd-company/api v5:takeover` CLI 已注册）。

### 5.3 前端与工程验证
- [x] `pnpm build && pnpm typecheck && pnpm test:unit` 全仓库 0 报错通过（99/99 单测），`@dofwd-company/agent-runtime test`（6/6）与 `@dofwd-company/web test`（2/2）通过。
- [x] 6 套 `req047-*` 集成测试（6/6）与关键既有回归套件 `m2a` / `m2b` / `m3` / `m4`（含 SIGKILL 恢复）/ `req021-agent-skills` / `req046-phase2-task-threads` / `req046-phase3-platform-mcp` 全部通过（说明：旧 IM 测试 `req030-dsh-mcp.test.js` 因调用已按 REQ-047 下线返回 `410 GONE` 的 `POST /chat/rooms` 未纳入通过计次）。
- [ ] 三视口（`1920×900` / `1440×900` / `390×844`）浏览器验证：经营总览、缺岗引导卡、九岗展示与控制中心乐观锁激活 — **待重启 `pnpm dev` 并重建干净开发环境企业数据后人工/浏览器复验**（旧 `pnpm dev` 进程运行期间后端与治理包已重新构建，且 DSH 容器需重建至 `req047-nine-role-v1`）。

## 6. 验证结果汇总（2026-12-27）

- **构建 / 类型检查 / 单元测试**：`pnpm build && pnpm typecheck && pnpm test:unit`（99/99 PASS）、`@dofwd-company/agent-runtime test`（6/6 PASS）、`@dofwd-company/web test`（2/2 PASS）。
- **REQ-047 专项集成测试（6/6 PASS）**：
  - `req047-phase1-governance-blockers.test.js`
  - `req047-phase2-nine-role-mcp.test.js`
  - `req047-phase3-s07-s08-autonomous.test.js`
  - `req047-p204-storage-takeover.test.js`（实测发现并修复 `quota-service.ts` `reserveBudget` 缺失 `controlStops` 急停拦截）
  - `req047-v5-sqlite-takeover.test.js`
  - `req047-p401-public-eval.test.js`
- **既有核心回归套件（10/10 PASS，剔除已退场旧 IM 写路由测试 `req030-dsh-mcp.test.js`）**：`m2a.test.js`、`m2b.test.js`、`m3.test.js`、`m4.test.js`（2 项，含 `airumo-sandbox` `pilot.json` 上限 2 竞态对齐与 Worker SIGKILL 恢复）、`req021-agent-skills.test.js`（10 角色数量对齐）、`req046-phase2-task-threads.test.js`（2 项，9+1 preset 与 `catalogVersion: '7'` 对齐）、`req046-phase3-platform-mcp.test.js`（显式 `projectCode` 与 `autoActivateTeam` 对齐）。
- **CLI 工具**：`apps/api/src/scripts/v5-takeover.ts`（`pnpm --filter @dofwd-company/api v5:takeover`）。
- **未修改参考目录**：`Airumo-V5-20261222/` 保持只读未改动。
