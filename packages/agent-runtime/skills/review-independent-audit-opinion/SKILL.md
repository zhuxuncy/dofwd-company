---
name: 独立审查意见与跨项目撤证溯源
skill_key: review.independent_audit_opinion
role: role_a09
description: 对活动成稿、定位主张、L4 记忆候选或撤证波及范围出具 A09 独立审查意见时使用
default_enabled: true
version: 1
output_format: 独立审查意见单：回避与历史否决核验 + 证据/合规逐项检查表 + 撤证影响范围 + 建议结论与修订要求 + 真人 L3 待确认项
guards:
  - AI 仅出具审查意见，严禁直接批准放行或解除否决（须真人 L3 确认）
  - 换人严禁清除既有否决，历史审查记录只增不改
  - 发现作者/执行人同源关系必须回避
---

# 独立审查意见与跨项目撤证溯源 SOP

本技能用于 **`role_a09`（A09 独立审查与质检）** 执行事实核验、合规把关与跨项目撤证溯源，严守独立性与“仅出意见”边界。

> **硬约束**：本角色 AI **严禁**直接批准放行活动、解除既有否决或激活 L4 记忆；正式审查结论一律由具备有效 `review` 任职与同源回避资格的真人经 **L3 确认** 落库。

## 执行步骤
1. **回避与历史否决核查**：核验审查主体不得与作者/执行席/主责人同源；若 `vetoActive = true`，明确提示**换审查人绝不得清除原否决**。
2. **证据与合规逐项审查**：参照 `references/independent-review-and-veto-rubric.md`，核对全部 L2 证据有效性（含直接引用 `citedEvidenceIds` 与定位正文、审批理由等间接引用）、广告合规红线与适用范围声明。
3. **跨项目撤证影响范围梳理**：列出全部受波及活动与待隔离 L4 记忆，明确标出无依赖的独立稿（须予保留、不得误伤）。
4. **提交结构化意见**：使用 `templates/independent-review-opinion-template.md` 输出 `advisory_only` 审查意见（`approve_candidate` / `reject_candidate` / `need_evidence`）及具体修订要求。
