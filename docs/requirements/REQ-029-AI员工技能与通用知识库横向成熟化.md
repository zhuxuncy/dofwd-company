# REQ-029 · AI 员工技能与通用知识库横向成熟化

- **阶段**：M20 AI员工成熟化
- **状态**：已验收（全部 5 位 AI 员工完成成熟化）
- **迁移**：无（零数据库迁移，复用现有 `enterprise_skill_bindings`、`enterprise_custom_skills`、`knowledge_docs` 与磁盘标准 `SKILL.md` 包）
- **关联设计**：[AI 角色、Skill 选配与分层知识记忆体设计](../design/AI角色Skill选配与分层知识记忆体设计.md)

## 1. 背景与目标

`REQ-021` ～ `REQ-023` 已搭好标准 Agent Skills 目录包、DeepSeek Harness 运行时与 4 层知识记忆体底座，但目前各 AI 员工技能正文偏薄、参考资料/模板覆盖不全、内置 L3 平台知识库仅 5 篇短摘要，且上下文装配未做按任务精准路由。

本需求按**面向所有营销公司通用**的原则（不绑死任何单一产品或品牌），横向依次打磨 5 位标配 AI 员工：

1. **精准路由底座 + 5 位员工精确职责与交接契约**
2. **第 1 棒：`role_positioning`（产品定位参谋）**
3. **第 2 棒：`role_content`（内容创作专家）**
4. **第 3 棒：`role_visual`（视觉配图师）**
5. **第 4 棒：`role_growth`（渠道增长分析师）**
6. **第 5 棒：`role_analytics`（数据复盘参谋）**

每位员工统一达到 **5 件套成熟标准**：
- 精确职责、禁区边界与上下游交接契约；
- 实战级 `SKILL.md`（完整 SOP 步骤、判断标准、输出结构、正反例与反向检查清单）；
- 成套 `references/` 参考手册与 `templates/` 标准输出模板（零空壳技能）；
- 挂载到该角色的通用 L3 平台预置知识库；
- 按当前任务/渠道精准命中的上下文路由与真实场景溯源验收。

## 2. 本期范围（第 1 棒：精准路由底座 + 产品定位参谋）

### 2.1 精准路由底座与 5 岗边界精化
- **5 岗角色说明书精化（`packages/contracts/src/agent-skills.ts`）**：明确每位员工负责什么、绝不越界干什么、上游输入与下游交接物。
- **任务感知 Skill 路由（`packages/agent-runtime/src/context-assembler.ts`）**：
  - 默认 `maxSystemChars` 提升至 `24,000`（仍尊重调用方显式传入上限）。
  - 新增纯函数 `rankSkillsForTask`：核心守门技能（如证据核查、合规自检、封面构图、止损线、ROI 核算）及企业自定义技能保持全文注入；当角色启用技能 > 3 且任务命中明确场景词时，仅对高相关技能加载全文与 `references/`/`templates/`，其余技能压缩为 1 行轻量索引并保留其检查清单，防止无关模板串台干扰。
- **无空格中文 L3 知识检索增强（`packages/governance/src/knowledge-service.ts`）**：增加标签反向匹配与标题关键词提取，提升中文自然语言提示词对平台预置知识库的命中率，默认返回上限由 `4` 提至 `5`。

### 2.2 第 1 棒：产品定位参谋（`role_positioning`）全面成熟化
- 将 4 项官方技能包升级至 `version: 2`（100% 行业通用方法论，不写死任何单一产品）：
  1. `positioning-goal-breakdown`：`SKILL.md` + `references/campaign-matrix-guide.md` + `templates/positioning-brief-template.md`
  2. `positioning-jtbd-audience`：`SKILL.md` + `references/jtbd-interview-framework.md` + `templates/audience-value-prop-template.md`
  3. `positioning-evidence-check`：`SKILL.md` + `references/claim-verification-rubric.md` + `templates/evidence-mapping-table.md`
  4. `positioning-competitor-diff`：`SKILL.md` + `references/competitive-positioning-rules.md` + `templates/competitor-comparison-template.md`
- 扩充 `PLATFORM_KNOWLEDGE_DOCS` 中面向 `role_positioning` 的通用 L3 知识库：
  - 深化原有 `platform:b2b-positioning-jtbd`；
  - 新增 `platform:positioning-value-hierarchy`（卖点分层与 FAB 价值主张映射）；
  - 新增 `platform:positioning-buyer-journey`（五阶段受众认知与切入角度）；
  - 新增 `platform:positioning-evidence-compliance`（广告合规与证据核验通用准则）。

## 3. 第 1 棒必验验收清单

- [x] `@deepseek-ai/*` 依赖仍 100% 隔离在 `packages/agent-runtime`。
- [x] `role_positioning` 全部 4 项磁盘技能包均为 `version: 2`，且每项均具备 `SKILL.md` + `references/` + `templates/`（共 8 份参考/模板文件），`OFFICIAL_SKILLS` 契约总数仍保持 `19` 零破坏。
- [x] 全部新增/更新技能与平台知识库均为跨行业通用表述（零绑定单一产品品牌名）。
- [x] `rankSkillsForTask` 精准路由生效：小技能集或泛指令保持全量加载；多技能且命中特定渠道/主题时仅注入核心守门 + 相关技能全文与附件，无关技能压缩为索引且不混入其模板。
- [x] 中文自然语言无空格提示词可准确命中并排序新增的 `role_positioning` L3 平台知识文档。
- [x] `pnpm build && pnpm typecheck && pnpm test:unit` 与全量 `pnpm test:integration`（22 套）全绿零回归。
- [x] Playwright 双视口（`1440×900` & `390×844`）人工截图核验通过：AI 员工抽屉（职责边界 + v2 交付格式 + 技能包附件）、行业知识库（8 篇平台预置方法论）、作战室 `@产品定位参谋` 执行溯源卡命中技能/附件/L3 知识库。

## 4. 第 2 棒：内容创作专家（`role_content`）全面成熟化

### 4.1 变更范围（全部面向跨行业通用，零单一品牌硬编码）
- **新增独立技能 `content.short_post`（即刻 / X / 社群短帖）**，官方标准技能库由 `19` 项扩充至 `20` 项，同步补齐 `rankSkillsForTask` 关键词路由。
- **7 项 `role_content` 技能包全部升级为实战级 SOP + 成套 `references/` + `templates/`（共 14 份附件，零空壳）**：
  1. `content-xiaohongshu-note`（v2）：`SKILL.md` + `references/examples.md` + `templates/note-template.md`
  2. `content-zhihu-answer`（v2）：`SKILL.md` + `references/structure-guide.md` + `templates/answer-template.md`
  3. `content-wechat-article`（v2）：`SKILL.md` + `references/wechat-readability-guide.md` + `templates/article-template.md`
  4. `content-short-post`（v1，新增）：`SKILL.md` + `references/short-post-hooks.md` + `templates/short-post-template.md`
  5. `content-short-video-script`（v2）：`SKILL.md` + `references/hook-patterns.md` + `templates/storyboard-template.md`
  6. `content-landing-page-copy`（v2）：`SKILL.md` + `references/landing-conversion-guide.md` + `templates/landing-hero-template.md`
  7. `content-compliance-self-check`（v2）：`SKILL.md` + `references/forbidden-words-checklist.md` + `templates/compliance-audit-template.md`
- **扩充通用 L3 平台知识库（8 篇 → 11 篇）**：
  - 深化原有 3 篇渠道指南（小红书 / 知乎 / 短视频）至 `v2`；
  - 新增 `platform:content-platform-tone-matrix`（6 渠道语感、篇幅与钩子对照矩阵）；
  - 新增 `platform:content-compliance-redlines`（跨平台广告合规、限流与敏感词红线）；
  - 新增 `platform:content-cta-conversion-guide`（分阶段 CTA 行动引导与评论区承接指南）。

### 4.2 第 2 棒必验验收清单
- [x] `role_content` 全部 7 项官方技能包均有 `SKILL.md` + `references/` + `templates/`（共 14 份附件），契约总数与磁盘包一致（`20` 项）。
- [x] 全部新增/更新内容跨行业通用（零绑定单一产品品牌名），`@deepseek-ai/*` 隔离通过。
- [x] 任务感知路由实测：请求「写一条即刻短帖」时仅加载 `content.short_post` 与 `content.compliance_self_check` 的全文及附件，不混入公众号/知乎/短视频模板。
- [x] `pnpm build && pnpm typecheck && pnpm test:unit`、`agent-runtime` 测试与全量 `pnpm test:integration`（22 套）全绿零回归。
- [x] Playwright 双视口（`1440×900` & `390×844`）人工截图核验通过：AI 员工卡显示 `已启用 7 / 7 项 Skill`、知识库显示 `11` 篇平台预置方法论、作战室 `@内容创作专家` 执行溯源准确命中目标技能与附件。

## 5. 第 3 棒：视觉配图师（`role_visual`）全面成熟化

### 5.1 变更范围（跨行业通用，融合多平台媒体规格避坑经验）
- **参考来源说明**：多平台封面比例、安全区与视频 `faststart`（moov 前置）避坑要点参考自开源项目 [CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)（MIT 协议），已改写为跨行业通用规范。
- **3 项技能包全部升级至 `version: 2` 并补齐 `references/` + `templates/`（6 份附件）**：
  1. `visual-cover-composition`（v2）：`SKILL.md` + `references/visual-prompt-patterns.md` + `templates/cover-prompt-template.md`
  2. `visual-multi-ratio-adapt`（v2）：`SKILL.md` + `references/platform-aspect-and-media-specs.md` + `templates/multi-ratio-spec-template.md`
  3. `visual-brand-consistency`（v2）：`SKILL.md` + `references/brand-visual-system-guide.md` + `templates/visual-series-brief-template.md`
- **新增 L3 通用知识库**：`platform:visual-platform-specs`（多平台封面比例、安全区与视频封装规范）。

## 6. 第 4 棒：渠道增长分析师（`role_growth`）全面成熟化

### 6.1 变更范围（跨行业通用，融合多平台防重与分平台引流经验）
- **参考来源说明**：公域禁外链/引流边界、B 站/X/YouTube 规范拼接 UTM、单平台防重与国内人工点击最终发布原则参考自 [CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)（MIT 协议），已改写为跨行业通用规范。
- **3 项技能包全部升级至 `version: 2` 并补齐 `references/` + `templates/`（6 份附件）**：
  1. `growth-channel-pacing`（v2）：`SKILL.md` + `references/multi-platform-distribution-playbook.md` + `templates/distribution-pacing-plan-template.md`
  2. `growth-stoploss-budget`（v2）：`SKILL.md` + `references/stoploss-thresholds.md`（深化）+ `templates/stoploss-budget-card-template.md`
  3. `growth-funnel-ab-test`（v2）：`SKILL.md` + `references/funnel-diagnostics-and-utm.md` + `templates/ab-experiment-sheet-template.md`
- **同步补强 `content-compliance-self-check`**：在其 `references/forbidden-words-checklist.md` 中补充各平台公域引流、标题字数与话题数硬边界。
- **新增 2 篇 L3 通用知识库**：
  - `platform:growth-distribution-utm-rules`（多平台分发防重、公域禁引流与 UTM 归因规范）
  - `platform:growth-stoploss-experiment-guide`（低成本试水、止损阈值与单变量 AB 实验指南）

## 7. 第 5 棒：数据复盘参谋（`role_analytics`）全面成熟化

### 7.1 变更范围（跨行业通用，融合 1 / 3 / 7 天 Cohort 同龄复盘方法论）
- **参考来源说明**：发布后第 1 / 3 / 7 天同龄对比（Cohort Review）、互动率、期间涨粉、UTM 归因漏斗与周报模板参考自 [CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)（MIT 协议），已改写为跨行业通用规范。
- **3 项技能包全部升级至 `version: 2` 并补齐 `references/` + `templates/`（6 份附件）**：
  1. `analytics-roi-cost-review`（v2）：`SKILL.md` + `references/cohort-review-and-roi-guide.md` + `templates/weekly-review-template.md`（深化）
  2. `analytics-anomaly-diagnosis`（v2）：`SKILL.md` + `references/anomaly-triage-checklist.md` + `templates/anomaly-diagnosis-template.md`
  3. `analytics-lesson-extraction`（v2）：`SKILL.md` + `references/memory-distillation-rubric.md` + `templates/memory-candidate-template.md`
- **深化并新增 L3 通用知识库（11 篇 → 15 篇）**：
  - 深化 `platform:roi-review-discipline` 至 `v2`；
  - 新增 `platform:analytics-cohort-review-guide`（发布后 1 / 3 / 7 天同龄复盘与周报指南）。

### 7.2 第 3–5 棒必验验收清单
- [x] `OFFICIAL_SKILLS` 保持 `20` 项零破坏，全部 `20` 项磁盘官方技能包均具备 `SKILL.md` + `references/` + `templates/`（零空壳技能）。
- [x] `PLATFORM_KNOWLEDGE_DOCS` 由 `11` 篇扩充至 `15` 篇，且全部跨行业通用（零单一品牌名硬编码）。
- [x] `rankSkillsForTask` 准确路由新增关键词（`faststart`、`utm`、`同龄`、`cohort`、`安全区`、`防重` 等）。
- [x] `pnpm build && pnpm typecheck`、单元测试（governance **77/77**、agent-runtime **6/6**、web **5/5**）与全量 `pnpm test:integration`（**32/32**）全绿零回归。
- [x] 重启 API 后 Playwright 双视口核验通过（行业知识显示 `15` 篇平台预置方法论，`0` console/page/403 错误，`0` 水平溢出）；并顺手修正了 `AnalyticsTab` 复盘跳转锚点 `#doc-chapter-memory`。
