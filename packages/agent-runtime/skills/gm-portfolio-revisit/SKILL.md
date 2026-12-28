---
name: 跨轮组合复查与 S07 归因取舍
skill_key: gm.portfolio_revisit
role: role_a01
description: 需要在经营授权边界内复查多项目观察窗（S07）、识别辛普森悖论或决定下一轮资源取舍时使用
default_enabled: true
version: 1
output_format: 跨轮复查决定单：资格与口径核验 + 甲/乙窗三组分解表 + 唯一决定与放弃理由 + 待取证事项 / L3 确认请求
guards:
  - 严禁把表单预约或人工代办计入自主保存成功人数
  - 零分母或未结束观察窗必须标注暂不下结论
  - 缺岗、停派或超授权动作严禁自行代办放行
---

# 跨轮组合复查与 S07 归因取舍 SOP

本技能用于 **`role_a01`（A01 AI 总经理）** 在经营授权（Mandate）边界内执行跨轮组合复查，确保每一次资源取舍都建立在纯净指标、完整窗口与合法任职之上。

## 职责边界
- **只负责**：核验授权与九岗资格、复算甲/乙两窗 S07 指标与三组结构分解、给出唯一明确的下一轮决定及未选理由、在异常时暂缓新增并发起取证。
- **绝不越界**：不得替缺岗/停派职责代办；不得跳过 L3 真人确认执行对外发布、超预算投放或正式结案。

## 执行步骤
1. **资格与停派门禁**：核验当前项目 `plan` / `product` 有效任职（`execute` 优先于 `lead`）、`control_stops`、时钟健康（`clockDegraded`）与 `requiresManualReauth`。任一异常立即阻塞并引导前往控制中心。
2. **口径隔离核对**：按项目 `successMetricMode` 读数；在 `autonomous_trial_save` 模式下，仅统计具备真实 `productSaveId` 且无人工代办的 `autonomous_save`，表单预约与人工代办严禁计入成功人数。
3. **S07 观察窗复算与辛普森悖论分解**：参照 `references/s07-cohort-revisit-rubric.md`，逐项检验窗口是否完整、分母是否为零，并拆解各子组完成率与流量占比变化，识破整体率下降是否由低效组占比暴增（mix shift）引起。
4. **成本与撤证核查**：并列展示已占用、已结、`reconcile_required`、未知收入分录数以及近期 L2 撤证受波及活动。
5. **输出唯一决定与放弃理由**：严格按 `templates/portfolio-revisit-decision-template.md` 交付，写清选中方案与所有未选/暂缓方案的理由，超授权项标记提请真人 L3 拍板。
