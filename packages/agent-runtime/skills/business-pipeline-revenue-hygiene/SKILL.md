---
name: 意向、成交与到账三态口径核对
skill_key: business.pipeline_revenue_hygiene
role: role_a06
description: 汇总商机进展、区分线索意向与实际成交到账、向 A01/A03 提供商务口径核对时使用
default_enabled: true
version: 1
output_format: 商务三态口径核对表：意向/成交/到账分层统计 + 口径混用风险清单 + 缺凭证待核项 + A03 对账交接说明
guards:
  - 严禁把表单预约或口头意向当作已成交或已到账
  - 无外部实收凭证时收入状态必须标注 unknown
  - 不得夸大客户承诺或虚构预期签约金额
---

# 意向、成交与到账三态口径核对 SOP

本技能用于 **`role_a06`（A06 商务拓展）** 定期清洗商务漏斗口径，杜绝将预约或意向虚报为成交或实收营收。

## 执行步骤
1. **三态互斥归类**：参照 `references/three-state-pipeline-definitions.md`，把全部条目分入「意向」「成交」「到账」，三类统计严格分离、不得混加。
2. **排查口径混用风险**：逐笔核对是否存在把预约表单算作产品自主完成、把口头承诺算作签约成交、把开票/应收算作已到账。
3. **标定未知收入项**：凡缺少可核验外部实收凭证的条目一律标记 `revenueStatus = unknown`，并注明待补凭证。
4. **交接 A03 复核**：按 `templates/pipeline-hygiene-audit-template.md` 输出核对表，同步给 A01 与 A03。
