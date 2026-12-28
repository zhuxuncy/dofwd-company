# DOFWD 研发建议书（v1.0）对照与修复回执

> **日期**：2026-12-27  
> **对照基线**：Jeff《DOFWD 自主经营与持续改善研发建议书》（v1.0，基于前一日 `0.1.0` 快照）  
> **当前仓库状态**：已完成 `REQ-047`（Airumo V5 全量对齐）、`REQ-048`（九岗 36 套标准技能包 + 24 篇 L3 知识库）、`REQ-049`（建议书剩余 6 项执行安全与口径缺口收口）

## 一、总体结论

建议书方向务实、定位精准，**与当前平台升级路线 100% 同频**。由于评审基于前一日 `0.1.0` 快照，其中一半以上问题已在 `REQ-047` 中落地；复核最新代码后确认仍存在的 **6 项真实缺口**，现已全部在 **`REQ-049`** 中完成修复并通过自动化测试验证。

---

## 二、逐项对照矩阵

| 建议书章节 | 关键问题 / 建议 | 当前状态 | 落地位置与关键实现 | 验证情况 |
| --- | --- | --- | --- | --- |
| **2.1–2.2 目标、事实与资金口径** | 预约误标 `firstTaskCompleted: true`、手动复盘缺账默认 `0` 误建议 `increase_focus` | ✅ **已闭环**（`REQ-047` + `REQ-049`） | • `marketing-service.ts`：预约改为 `eventKind: 'lead_reservation', firstTaskCompleted: false`，与 `autonomous_save` / `assisted_save` 互斥<br>• `autonomous-operating-rules.ts`：S07 甲/乙窗复算、辛普森悖论三组分解、`no_sample`/`window_incomplete`<br>• `operations-rules.ts` & `operations-service.ts`：手动 `runPortfolioReview` 对 `autonomous_trial_save` 仅计 `autonomous_save`，缺账传 `netValueUnits: null`，存在未知收入且净值未正时禁止推荐 `increase_focus` | `req047-phase1`、`autonomous-operating-rules.test.ts`、`operations-rules.test.ts`、`req049-hardening.test.js` 全通过 |
| **2.3 持久化复查与重启恢复** | 到期处理器原为空壳仅打日志，关页或重启后永久漏查 | ✅ **已闭环**（`REQ-047`） | • PG 持久化 `operating_mandates` / `operating_matters` / `matter_handovers` / `portfolio_revisit_jobs`<br>• `apps/worker/src/main.ts`：真实调用 `executeScheduledRevisitJob` + 启动与周期 `recoverDueRevisitJobs` 补扫，防重并保证 `already_terminal` | `req047-phase3-s07-s08-autonomous.test.js` 通过 |
| **2.4 防旧稿覆盖、防重复收费与撤证一致** | `requestId` 拼 `attemptCount`、先写活动后验租约、双入口撤证不一致、急停漏拦预占 | ✅ **已闭环**（`REQ-047` + `REQ-049`） | • `marketing-runner.ts` & `worker/main.ts`：模型 `requestId` 改为按任务/步骤稳定标识（`mkt:<taskId>:<step>`，移除 `attemptCount`）<br>• `marketing-service.ts`：新增 `commitFencedCampaignPipelineOutputs`，同事务锁任务租约并校验 `generation`、急停与活动非 `suspended`/未归档后，原子写回活动并完结租约<br>• `quota-service.ts`：企业行锁共享上限 + 活跃 `controlStops` 硬拦截<br>• `evidence-service.ts`：证据页与线程确认卡统一调用 `revokeEvidenceItemWithCascade`（直接+间接引用） | `req047-p204`、`req047-phase1`、`req049-hardening.test.js`、`m4`（含真 `SIGKILL` 恢复）全通过 |
| **2.5 岗位负责到验收与并发审批** | 并发接收/拒绝竞态、审批后改稿不失效、复验未绑修复版本/内部代录未区分 | ✅ **已闭环**（`REQ-047` + `REQ-049`） | • `operations-service.ts`：`decideHandover` 条件更新 `WHERE status = 'pending'`；`submitTicketRepair` 递增 `repairRevision` 并清空旧 QA/复验；`submitTicketQa` 绑定 `qaVerifiedRevision`；`submitCustomerRetest` 支持 `customerProofRef` 与 `recordedByInternalProxy`（内部代录保持 `awaiting_retest` / `internal_proxy_pending`）<br>• `marketing-service.ts`：`updateCampaignBasicInfo` 修改 `approved` 活动自动回退 `in_review` 并递增 `revisionNo` | `m3`、`req047-phase3`、`req049-hardening.test.js` 全通过 |
| **2.6 经验来源、原子注入与技能回滚** | L4 超预算截断末尾反例/范围、兜底模板与真实模型混同、技能原地覆写无回滚 | ✅ **已闭环**（`REQ-048` + `REQ-049`） | • `context-assembler.ts`：单条 L4 经验**原子注入**，空间不足整条跳过并记录至 `skippedMemories`，绝不截断 `适用范围` / `反例提醒`<br>• 迁移 `0036`：`experience_memories` 新增 `origin_kind` / `generation_request_id` / `sample_snapshot_json`；`marketing-ai.ts` 兜底模板标 `fallback_template` 并加 `[待验证假设] ` 前缀<br>• 迁移 `0036`：新增 `enterprise_custom_skill_snapshots` 不可变版本快照表；`skills-service.ts` & `routes/skills.ts` 支持 `GET .../snapshots` 与 `POST .../rollback` | `agent-runtime` 7/7（复现 22k vs 23k 边界）、`req049-hardening.test.js` 全通过 |
| **附录 B · 九岗治理与 V5 接管** | 9+1 岗位、仅出意见锁、全岗技能/知识库、V5 SQLite 接管与公开演练 13 项 | ✅ **已闭环**（`REQ-047` + `REQ-048`） | • 10 位 AI 员工全部配备标准 `SKILL.md` + `references/` + `templates/`（共 **36 套**）及内置 L3 平台知识库（**24 篇**）<br>• `A03`/`A09`/`T01` 锁定 `advisoryOnly`，旧 IM 写入旁路返回 `410 GONE`<br>• `v5:takeover` CLI 支持冻结校验与 0 差异对账；`P4-01` 公开演练 13 项适配器通过 | `req047-*` 6/6、`governance` 101/101、`agent-runtime` 7/7、`web` 2/2 全通过 |

---

## 三、一个补充的工程边界说明

关于建议书 2.4「稳定 `requestId` 防止重试重复计费」：当前模型网关（[server.ts](../../apps/model-gateway/src/server.ts)）已按 `(enterpriseId, requestId)` 校验：
- `succeeded` → 幂等复用既有结果（零重复扣费）；
- `in_flight` / `unknown` → 返回 `409 CONFLICT` 转待核，禁止盲目重试；
- `failed` → 当前保守返回 `409 CONFLICT` 提示更换新 `requestId` 后重试；后续接入真实付费厂商时，可根据供应商是否明确返回「未计费失败」再细化允许安全重跑的白名单。

---

## 四、尚未完成项（诚实声明）

1. **三视口浏览器真机复验**：需重启本地 `pnpm dev` 并以全新 `airumo-sandbox` 开发企业数据验收「控制中心」「经营总览」「待我处理」与右侧产物工作台（含 **ISS-003** 视频/灯箱）。
2. **真实产品端回传与外部渠道对接**：当前 S07/S08 测试基于合成样本与本地模拟适配器，真实 Airumo 产品端 `productSaveId` 上报及付费模型压测待试点确定后专项联调。
3. **第三章长期演进方向**（并行生成盲评、自动技能演进、Temporal / LangGraph 评估）：按建议书共识，暂不进入首版。

---

## 五、首次评审待拍板的 3 个问题

1. **试点产品与真实保存证据源**：首个试点产品定为 Airumo 还是其他？哪套产品侧事件/记录作为「用户本人保存首份成果」的唯一可信凭证？
2. **授权负责人**：谁有权批准、暂停、恢复和终止持续经营授权（Mandate）？
3. **首轮权限与费用边界**：首轮只读复查允许哪些动作（是否仅限读取产品数据与起草内部建议，禁止外发与联系客户）？模型费用上限设定多少？
