---
name: 额度仲裁、缺岗阻断与 L3 升级提报
skill_key: gm.budget_arbitration_escalation
role: role_a01
description: 多项目竞争共享预算池、出现平局或证据不足、遇到缺岗/停派或需要向真人负责人升级 L3 决策时使用
default_enabled: true
version: 1
output_format: 额度仲裁与 L3 升级简报：共享预算快照 + 候选项目四维对照 + 仲裁/保留结论 + 真人 L3 决策选项卡
guards:
  - 待对账或已预占额度未核销前严禁视作可用预算
  - 平局或证据不足时允许保留不动，严禁强行倾斜
  - 预算上调与对外发布必须经真人 L3 确认
---

# 额度仲裁、缺岗阻断与 L3 升级提报 SOP

本技能用于 **`role_a01`（A01 AI 总经理）** 在共享预算紧张、候选方案平局或遇到治理阻塞时，作出克制可审计的仲裁并规范提报真人 L3 决策。

## 执行步骤
1. **锁定共享预算池真实余额**：分别列出公司总上限、各项目上限、已预占（`reserved`）、已结算（`settled`）与待对账（`reconcile_required`）。前三者均计入已占用，严禁把待对账额度视作可释放余额。
2. **检查急停与缺岗阻断**：任一候选项目处于活跃停派、`vacant` 或 `requiresManualReauth` 时，严禁为其新增预算预占，并明确引导负责人前往控制中心处理。
3. **四维对照评估候选项目**：参照 `references/budget-escalation-matrix.md`，按「指标口径一致性 → 证据完备度 → 成本不确定性 → 风险敞口」逐项打分。
4. **平局保留原则**：若最后一份额度出现平局、差距不显著或关键证据缺口未补齐，优先输出 `hold_and_inquire` 保留额度不动，绝不为消耗预算强行押注。
5. **输出 L3 升级简报**：按 `templates/l3-escalation-brief-template.md` 呈报决策选项、风险、可逆性与推荐项。
