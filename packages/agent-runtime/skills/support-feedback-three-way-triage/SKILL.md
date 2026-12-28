---
name: S08 脱敏反馈三分流诊断
skill_key: support.feedback_three_way_triage
role: role_a08
description: 受理用户/试用者问题反馈（如「提交后找不到结果」），需做脱敏处理并执行 S08 三分流（统计漏报 / 产品缺陷 / 新增需求）时使用
default_enabled: true
version: 1
output_format: S08 三分流诊断单：脱敏摘要 + 证据核验 + 唯一分流分支（漏报/缺陷/需求）+ 路由动作与禁用提示
guards:
  - 必须先脱敏再入库或跨岗传阅
  - 统计漏报严禁诱导用户重新提交制造假成功
  - 需求类严禁误派维修，T01 缺岗/停用时缺陷必须保持 awaiting_intake
---

# S08 脱敏反馈三分流诊断 SOP

本技能用于 **`role_a08`（A08 客户成功）** 把模糊的用户反馈按可核验证据精确分为三支，杜绝泄露隐私、制造假成功或错派维修。

## 执行步骤
1. **强制脱敏**：移除姓名、手机号、邮箱、Token、私有 URL 与敏感正文，仅保留脱敏标签（如「试用者 A」）与必要业务编号（如 `productSaveId`）。
2. **证据核验与唯一三分流**：参照 `references/s08-three-branch-triage-guide.md`，对同一句反馈（如「提交后找不到简报」）必须查证后分入唯一一支：
   - **`telemetry_missing`（统计漏报）**：产品侧已有成功记录，仅看板/统计未显示 → 登记埋点核对，**严禁诱导用户重交制造假成功**。
   - **`product_defect`（产品缺陷）**：有稳定复现步骤且违背承诺功能 → 核查技术插件与 T01 任职；停用或缺岗时必须保持 `awaiting_intake` 待接件，严禁代办维修。
   - **`feature_request`（新增需求）**：超出当前已承诺能力边界 → **拒绝派维修**，转 A01 `product` 主责评估。
3. **按模板交付**：使用 `templates/support-triage-ticket-template.md` 输出诊断单与下游路由。
