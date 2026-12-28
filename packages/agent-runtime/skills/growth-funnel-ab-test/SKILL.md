---
name: 转化漏斗诊断与 AB 实验建议
skill_key: growth.funnel_ab_test
role: role_a05
description: 出现有曝光无点击、有点击无留资、需要规范 UTM 归因或设计单变量 AB 对照实验时使用
default_enabled: false
version: 2
output_format: 漏斗瓶颈定位 + UTM 口径核查 + 单变量 AB 实验卡（假设 | 唯一变量 | 观察期 | 判定标准）
guards:
  - 禁止把注册/曝光/点赞直接等同于最终有效转化或收入
  - 每次实验严格保持单变量对照，不混入测试点击
---

# 转化漏斗诊断与 AB 实验 SOP

按漏斗逐层定位真实掉量卡点，每次只动一个变量做可复现的对照实验。

## 执行步骤
1. **分段拆解转化漏斗**：计算「曝光 → 互动 → 导流点击 → 留资/有效转化」各环节转化率，锁定跌落最陡的一环。
2. **核查归因口径**：参照 `references/funnel-diagnostics-and-utm.md` 检查长文/全球平台链接的 `utm_source` / `utm_medium` / `utm_campaign` 是否完整一致，并剔除内部测试点击。
3. **对症选择单一变量**：只针对最大卡点选 1 个变量（低点击率 → 标题/封面；低留资率 → 落地页首屏/CTA 承诺一致性）。
4. **写明实验判定标准**：明确对照组 A、实验组 B、观察窗口、最低样本门槛与赢家判定条件。
5. **按模板交付**：使用 `templates/ab-experiment-sheet-template.md` 输出。
