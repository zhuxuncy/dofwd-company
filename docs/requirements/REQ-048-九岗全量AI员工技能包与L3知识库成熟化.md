# REQ-048 · 九岗全量 AI 员工技能包与 L3 知识库成熟化

- **阶段**：M39 全岗技能与知识库补齐
- **状态**：已验收（全仓构建/类型检查/单测及 4 套相关集成测试通过）
- **迁移**：无（零数据库迁移，复用现有 `OFFICIAL_SKILLS`、`PLATFORM_KNOWLEDGE_DOCS` 与磁盘标准 `SKILL.md` 包体系）
- **关联需求**：[REQ-029](REQ-029-AI员工技能与通用知识库横向成熟化.md)、[REQ-047](REQ-047-AirumoV5全量对齐与九岗自主经营闭环.md)

## 1. 背景与目标

在 `REQ-047` 完成「4 营销专家 → 9+1 岗位（`role_a01..role_a09` + `role_t01`）」升级后，盘点发现：
- 原有 4 个营销岗已具备 23 个官方标准 Skill 包与 15 篇内置 L3 平台知识库；
- 新拆分的 6 个经营/治理岗（`role_a01` / `role_a02` / `role_a06` / `role_a08` / `role_a09` / `role_t01`）官方 Skill 与匹配的 L3 知识库均为 **0**；
- `role_a03`（财务与经营分析）偏重营销同龄复盘，缺少「独立核算对账、迟到凭证防重与未知收入隔离」专属技能与知识。

本需求以**跨行业通用、零单一品牌硬编码、零空壳技能包**为原则，补齐剩余 6 岗及 `role_a03` 独立核算能力，使 **10 位标配 AI 员工全部达到与 `REQ-029` 同等的五件套成熟标准**：
- 官方 Skill 总数：`23 → 36`（全部具备 `SKILL.md` + `references/` + `templates/`，共新增 39 个文件）；
- 内置 L3 平台通用知识库：`15 → 24`（新增 9 篇，含 1 篇 `roleKeys: []` 全岗通用总纲，覆盖全部 10 个岗位）。

## 2. 新增 13 项官方标准技能包矩阵

| 岗位 | Skill Key | 目录名 | 名称 | 权限边界说明 |
| --- | --- | --- | --- | --- |
| `role_a01` | `gm.portfolio_revisit` | `gm-portfolio-revisit` | 跨轮组合复查与 S07 归因取舍 | 仅在授权边界内复查取舍；外发/扩预算须 L3 确认 |
| `role_a01` | `gm.budget_arbitration_escalation` | `gm-budget-arbitration-escalation` | 额度仲裁、缺岗阻断与 L3 升级提报 | 缺岗/停派绝不代办，平局允许保留不动 |
| `role_a02` | `research.market_competitor_watch` | `research-market-competitor-watch` | 行业与竞品动态追踪报告 | 严禁编造数据与无出处推断，不得批准产品规格 |
| `role_a02` | `research.counter_evidence_challenge` | `research-counter-evidence-challenge` | 反证收集与核心假设证伪 | 主动呈现不支持当前方案的反证与不确定性 |
| `role_a03` | `ledger.independent_reconciliation_opinion` | `ledger-independent-reconciliation-opinion` | 独立核算对账与迟到凭证意见 | **仅出复算/对账意见**；正式过账/调账须真人 L3 确认 |
| `role_a06` | `business.handover_qualification` | `business-handover-qualification` | 商机交接、拒收缺口与补证闭环 | 允许拒收并记录缺口，发起方不得自行验收 |
| `role_a06` | `business.pipeline_revenue_hygiene` | `business-pipeline-revenue-hygiene` | 意向、成交与到账三态口径核对 | 严禁把预约或意向当作实收到账 |
| `role_a08` | `support.feedback_three_way_triage` | `support-feedback-three-way-triage` | S08 脱敏反馈三分流诊断 | 区分统计漏报/产品缺陷/产品需求，漏报禁诱重交 |
| `role_a08` | `support.customer_retest_closure` | `support-customer-retest-closure` | 修复后原用户复验与结案追踪 | 未经原反馈用户真实复验不得标解决 |
| `role_a09` | `review.independent_audit_opinion` | `review-independent-audit-opinion` | 独立审查意见与跨项目撤证溯源 | **仅出审查意见**；严禁代批准/代解除否决 |
| `role_a09` | `review.delivery_qa_opinion` | `review-delivery-qa-opinion` | 交付与修复质检意见 | **仅出质检意见**；修复人与质检人严格同源回避 |
| `role_t01` | `tech.minimal_fix_draft` | `tech-minimal-fix-draft` | 最小变更修复草案与复现证据包 | 插件启用且在任才受理，严禁自检结案 |
| `role_t01` | `tech.impact_rollback_plan` | `tech-impact-rollback-plan` | 变更影响面评估与回退预案 | 明确可执行的回退触发条件与验证步骤 |

## 3. 新增 9 篇 L3 平台通用知识库

1. `platform:nine-role-governance-charter`（`methodology`，`roleKeys: []` 全岗可见）：九岗职责边界、在任校验与 L3 真人确认总纲
2. `platform:s07-autonomous-metric-and-simpson`（`methodology`，`role_a01`/`role_a03`/`role_a05`）：S07 自主完成率口径、预约/代办隔离与辛普森悖论归因手册
3. `platform:budget-arbitration-and-escalation`（`methodology`，`role_a01`/`role_a03`/`role_a05`）：共享预算额度仲裁、平局保留与 L3 升级拍板规范
4. `platform:research-sourcing-and-falsification`（`competitor`，`role_a02`/`role_a01`/`role_a07`）：行业竞品研究信源分级与反证证伪方法论
5. `platform:independent-ledger-reconciliation`（`methodology`，`role_a03`/`role_a01`/`role_a06`）：独立核算同源回避、迟到凭证防重与未知收入隔离准则
6. `platform:business-handover-three-states`（`methodology`，`role_a06`/`role_a01`/`role_a03`）：商机交接拒收补证与意向/成交/到账三态口径指南
7. `platform:s08-support-triage-and-retest`（`methodology`，`role_a08`/`role_a01`/`role_t01`/`role_a09`）：S08 脱敏反馈三分流与原用户复验闭环规范
8. `platform:independent-review-veto-and-qa`（`brand_guide`，`role_a09`/`role_a04`/`role_a07`/`role_t01`）：独立审查回避、一票否决只增不改与跨项目撤证溯源准则
9. `platform:technical-minimal-fix-and-rollback`（`methodology`，`role_t01`/`role_a09`/`role_a08`）：技术修复最小变更、可核验前后证据与回退预案规范

## 4. 验收标准

- [x] `OFFICIAL_SKILLS` 增至 **36** 项，全部 10 位 `AI_ROLE_KEYS` 均拥有至少 2 项官方标准技能包；全部 36 项磁盘包均包含 `SKILL.md` + `references/` + `templates/`（零空壳）。
- [x] `PLATFORM_KNOWLEDGE_DOCS` 增至 **24** 篇，全部 10 位 `AI_ROLE_KEYS` 在无空格中文自然语言检索下均可命中对应 L3 知识文档。
- [x] `A03` / `A09` / `T01` 新增技能的 `SKILL.md` 与 `guards` 均显式锁定「仅出意见/草案，严禁代过账/代批准/代签收/自检结案」。
- [x] `context-assembler.ts` 完成全部 13 项新技能的关键词路由与核心守门技能注册。
- [x] `analytics-lesson-extraction/templates/memory-candidate-template.md` 与 `content-video-production/references/workbench-protocol.md` 清理旧角色文案。
- [x] `pnpm build && pnpm typecheck && pnpm test:unit`（100/100）、`@dofwd-company/agent-runtime test`（6/6）、`@dofwd-company/web test`（2/2）以及 `req021` / `req022` / `req023` / `req047-phase2` 集成测试全部通过（另说明：历史迁移测试 `req041-merge-role-visual.test.js` 的 10 角色与 36 技能契约断言已过，后续因 `0026` 迁移输出历史角色名 `role_content` 与 `REQ-047` 全局替换后的断言 `role_a04` 不符未计入通过）。
