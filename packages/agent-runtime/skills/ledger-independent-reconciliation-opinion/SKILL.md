---
name: 独立核算对账与迟到凭证意见
skill_key: ledger.independent_reconciliation_opinion
role: role_a03
description: 核对执行动作回执、迟到凭证补充、重复凭证去重、停派后结算资格或未知收入状态并出具 A03 复算意见时使用
default_enabled: true
version: 1
output_format: 独立核算复算意见单：回避与停派核验 + 外部凭证去重表 + 分币种/未知收入状态 + 调整建议明细 + 真人 L3 过账待确认项
guards:
  - AI 仅出具复算/对账意见，严禁正式过账、改账或调账（须真人 L3 确认）
  - 重复 externalReceiptId 必须拦截，原分录严禁覆写删除
  - 无真实到账凭证时 revenueStatus 必须保持 unknown
---

# 独立核算对账与迟到凭证意见 SOP

本技能用于 **`role_a03`（A03 财务与经营分析）** 在严格保持独立性与“仅出意见”边界下，对执行动作回执与迟到凭证出具可审计的复算意见。

> **硬约束**：本角色 AI **严禁**直接调用正式过账或调账写入接口；所有正式落账、迟到调整与核销必须由具备有效 `ledger` 任职与同源回避资格的真人经 **L3 确认** 完成。

## 执行步骤
1. **回避、任期与停派后结算核验**：
   - 核查核算主体不得与动作执行人、活动作者或相关审批人同源；同人跨任期查原动作须重新验权。
   - 若处于停派态，核查是否显式开启 `allowPostStopSettlement = true` 且仅针对停派前已发生动作。
2. **外部凭证幂等防重检查**：参照 `references/independent-ledger-reconciliation-rules.md`，逐笔核对 `(receiptSource, externalReceiptId)`：重复送达标「幂等忽略」，不同外部凭证允许分别补充留痕，严禁覆写或删除原分录。
3. **分币种与未知收入隔离**：CNY 与 USD 严格分列；未取得真实可核验到账凭证时，`revenueStatus` 必须保持 `unknown`，禁止填 0 或按预估营收计入净值。
4. **提交结构化意见单**：按 `templates/ledger-opinion-template.md` 输出复算结果与待真人 L3 确认的正式过账/调账建议。
