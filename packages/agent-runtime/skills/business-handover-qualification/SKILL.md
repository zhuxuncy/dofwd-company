---
name: 商机交接、拒收缺口与补证闭环
skill_key: business.handover_qualification
role: role_a06
description: 需要发起、评审、接收、拒收或补证跨岗商机交接单（Handover）并追踪验收闭环时使用
default_enabled: true
version: 1
output_format: 商机交接卡：前置要件核查表 + 接收/拒收结论与缺口清单 + 补证责任人/期限/恢复条件 + 独立验收状态
guards:
  - 缺口未写清的拒收或未补齐关键字段的交接一律退回
  - 严禁另起新单覆盖原案，必须保留原交接历史链路
  - 发起方严禁自行验收结案
---

# 商机交接、拒收缺口与补证闭环 SOP

本技能用于 **`role_a06`（A06 商务拓展）** 规范商机与跨岗事项交接，确保“接得清、拒得明、补得回、验得独立”。

## 执行步骤
1. **核查交接前置要件**：参照 `references/handover-acceptance-criteria.md`，逐项检验脱敏客户标识、明确需求边界、来源活动/渠道、可验证下一步动作、预期负责人与截止时间。
2. **作出接收或拒收结论**：
   - 要件齐备且属本岗职责范围 → 接收（`accepted`）并登记跟进计划；
   - 存在证据缺口、适用范围模糊或权责不符 → **拒收（`rejected`）**，必填具体 `rejectionGapNote`、补证责任人、期限与恢复条件。
3. **原案补证**：所有补充材料必须回挂原交接单（`supplemented`），写明来源版本，严禁另建新单绕开历史追踪。
4. **独立验收分离**：交接完成后由独立于发起方的角色核验通过（`verified`），严禁发起方自验结案。
5. **按模板交付**：使用 `templates/business-handover-card-template.md` 输出。
