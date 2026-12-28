# REQ-051：总控助手人话化表达与混合式智能 UI

- **状态**：已验收
- **里程碑**：M42 对话体验人话化与混合式智能 UI
- **关联前置**：REQ-046（Agent Harness 与任务线程工作台）、REQ-050（公司基线变更提案与 L3 确认闸门解耦）

## 1. 目标与背景

解决日常对话中的两个核心体验问题：

1. **输出晦涩、工程味重**：总控助手和后台 AI 员工常在正文中暴露 `L1/L2/L3/L4`、`A01–A09`、`REQ-xxx`、`EV-xxx`、`UUID`、`expectedSha256`、`valueProps`、`S07/S08` 等底层术语；前端执行步骤与确认闸门文案也残留类似代号，不利于老板和业务负责人快速理解。
2. **纯文本难以直观呈现数据与内容**：查看小红书等渠道推广数据、转化漏斗、预算消耗、推广草稿或产品资料变更对照时，缺少图文结合的可视化卡片和一键追问/跳转交互。

本需求一次性落地 **全链路「说人话」（老板视角）** 与 **混合式双轨智能 UI**（原生防幻觉组件卡片 + 声明式智能块 + 离线安全沙箱 HTML 预览）。

## 2. 必须实现的行为

### 2.1 全链路「说人话」规范（老板视角）

改造范围覆盖：① 总控助手提示词、② 全部 10 位 AI 员工提示词、③ 前端执行步骤标签与确认闸门文案。

- **结论先行**：先用 1–3 句大白话讲清结论、关键变化与下一步建议，不堆砌工具调用流水账。
- **内部术语翻译表**（底层字段、工具参数与审计治理逻辑保持严格不变）：

| 内部术语 | 对外人话表达 |
| --- | --- |
| L1 产品档案 / `tagline` / `valueProps` / `ctaText` / `forbiddenClaims` | 产品档案 / 一句话定位 / 核心卖点 / 行动引导语 / 禁用宣传红线 |
| L2 证据 / `EV-xxx` | 已核实的事实依据（正文不主动贴 `EV-` 编号，用户追问时再提供） |
| L3 知识库 / L3 确认闸门 | 公司资料库 / 需要你确认 |
| L4 经验记忆 | 团队经验库 |
| A01–A09 / T01 / `role-a0x` | 对应中文岗位名（项目负责人、渠道运营同事、经营核算同事、内容创作同事、数据分析同事、客服反馈同事、产品策略同事、流程运营同事、独立审核同事、技术同事） |
| UUID / `itemId` / `proposalId` / `expectedSha256` / `REQ-xxx` / `S07/S08` / `Plan A` / `payload` | 正文禁止出现（仅用户主动追问底层编号或技术细节时展开） |

- `computeStableRoleRevision` 纳入 `personaPolicyVersion: 'req051-v1'`，确保已有企业重连时自动刷新预设配置。

### 2.2 混合式双轨智能 UI 架构

- **Track 1（工具权威视图，零幻觉）**：前端从本轮已成功完成的 MCP 工具返回 JSON 中确定性提取并置顶渲染原生卡片（数字 100% 真实、不占模型上下文、格式永不出错），默认精简并支持展开明细：
  - `company_get_analytics` / `company_get_channels` → **渠道与推广数据看板**（KPI、可切换多序列 SVG 折线趋势图、多平台对比柱状图、Top 笔记/作品图文榜、转化漏斗、快捷行动条）。
  - `company_get_product_analytics` → **产品增长漏斗与趋势**（核心 KPI、转化漏斗、趋势图、来源分布）。
  - `company_get_usage_and_budget` → **预算与模型消耗简报**（预算进度条与预警、调用/Token/成本 KPI）。
  - `company_get_inbox` → **待我拍板与待办清单**（待确认 / 待审校 / 待外发 / 派单数量与明细列表）。
  - `company_list_campaigns` / `company_get_campaign_detail` / `company_create_campaign_draft` / `company_submit_campaign_deliverable` → **内容与选题预览卡片**（封面、平台、中文状态、红线体检结果与工作台入口）。
  - `company_get_baseline_proposal` → **产品资料变更对比卡**（改前 vs 改后逐项对照 + 事实依据变化与可信度徽章）。
- **Track 2（AI 声明式卡片 + 离线安全沙箱）**：
  - 扩展 Markdown 智能围栏：`kpi` / `metrics`、`chart` / `chart-json`、`trend`、`funnel`、`ranking`、`preview-card`、`compare`、`actions`、`html-widget` / `ui-sandbox`。
  - 流式输出未闭合时显示对应中文占位提示，避免原始 JSON/HTML 闪烁；JSON 解析失败优雅降级为普通代码块。
  - `html-widget` / `ui-sandbox` 仅在用户明确要求自定义交互看板/计算器/演示页时使用。

### 2.3 安全与治理边界

- **行动按钮**：
  - `prompt`：空闲时直接发送追问，生成中友好提示稍候。
  - `navigate`：仅放行站内白名单路径 `/app/...`（拦截 `//`、`http:`、`javascript:` 及控制字符）。
  - `open_workbench`：切换并展开右侧产物工作台对应标签页。
  - `open_html_preview`：在右侧 `PreviewSplitPane` 中以离线安全沙箱放大预览。
  - 任何审批通过、对外发布、资料生效动作仍严格走现有确认闸门或右侧工作台，不绕过权限与治理校验。
- **离线安全沙箱隔离**：
  - `SandboxedHtmlWidget` 使用 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcDoc={...}>`，严禁 `allow-same-origin`、`allow-top-navigation`、`allow-popups`。
  - 强制注入严格离线 CSP：`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;`（零 Cookie、零登录态、零外网依赖，局域网离线可用）。
  - 高度回传校验 `event.source === iframe.contentWindow` 与 `widgetId`，钳制在 `[160, 720]` px。
  - 普通 `.html` 文件预览保持原有 `sandbox=""` 隔离等级不变，仅 `source === 'smart_widget'` 使用 `SandboxedHtmlWidget`。

## 3. 验收标准

- [x] `config.ts` 中总控助手与全部 10 位 AI 员工均注入 `PLAIN_LANGUAGE_COMMUNICATION_GUIDE`，总控助手注入 `SMART_UI_OUTPUT_GUIDE`，`computeStableRoleRevision` 纳入 `personaPolicyVersion: 'req051-v1'`。
- [x] 前端 `DshTranscriptView.tsx` 与 `ConfirmationGateBar.tsx` 清洗 `L1/L2/L3` 与 `role-a0x` 残留展示文案。
- [x] `MiniCharts.tsx` 新增零依赖原生 SVG `TrendLineChart`（多序列切换、中文大数简写、悬浮精确 Tooltip、空态/单点/全零安全降级）。
- [x] `smart-ui/` 完成核心模块（`types.ts`、`tool-extractors.ts`、`sandbox-doc.ts` + `SandboxedHtmlWidget.tsx`、`SmartUiRenderer.tsx`），完整覆盖 5 大场景组件与离线沙箱。
- [x] `markdown-blocks.ts`、`MarkdownMessage.tsx`、`DshTranscriptView.tsx`、`FilePreviewModal.tsx`、`ThreadArtifactPane.tsx`、`AgentChatWorkspace.tsx`、`workspace-chat.css` / `ui.css` 全部接通并适配亮/暗双主题与窄屏。
- [x] 自动化测试全过（智能围栏流式占位、6 类权威工具提取器与空态降级、路由白名单校验、沙箱 CSP 校验、后端人话提示词校验）。
- [x] `@dofwd-company/api` 与 `@dofwd-company/web` 构建通过（0 错误）。

## 4. 验证记录

- `pnpm -C dofwd-company --filter @dofwd-company/web test`：6/6 通过（含 `markdown-blocks.test.ts` 与 `smart-ui/tool-extractors.test.ts`）。
- `node --test dofwd-company/apps/api/dist/test/req051-plain-language-prompt.test.js`：2/2 通过。
- `pnpm -C dofwd-company --filter @dofwd-company/api build`：通过（0 错误）。
- `pnpm -C dofwd-company --filter @dofwd-company/web build`：通过（0 错误）。

## 5. 真机走查后的体验收口（req051-v2）

基于小红书新号（0 粉丝、0 笔记、未接产品分析数据源）实测反馈，追加 3 项精修：

1. **零信息损失的渐进式人话表达**：
   - `PERSONA_POLICY_VERSION` 升级至 `req051-v2`；清理 `config.ts` 后半段残留的 `A03/A09/T01`、`Plan A`、`L1–L4`、`REQ-047` 等自相矛盾表述，并显式标注 `agent_preset` 仅供后台调用。
   - 按信息密度自适应篇幅：空数据/状态确认 2–4 句直给结论；有数据复盘保留关键数字但不照抄卡片；剧本/分镜/推文全文 100% 完整展示不缩写。
   - 增加回复前 4 项硬性自检：禁英文 JSON 键名与状态值、禁内部代号、所有时间统一换算北京时间（UTC+8）、末尾附可点击 `actions` 按钮。
2. **状态感知智能 UI（消除空看板与失配按钮）**：
   - 渠道全 0 且无漏斗活动时收敛为紧凑「冷启动」状态卡（附北京时间最近同步时刻与冷启动动作：`起草第一篇小红书图文`、`看看新号冷启动打法`、`打开渠道账号检查`）。
   - 产品增长数据源未接入且全 0 时静默隐藏；已接入但暂无指标时展示紧凑「待回流」提示卡。
   - 待办为 0 时展示紧凑「已清空」提示卡。
   - 只要存在真实数据（非 0），完整展示 KPI、折线趋势图、排行榜、漏斗和复盘按钮，绝不丢失任何数字。
3. **对话区呼吸感间距**：放宽消息间距、头像间距、单条回复内部垂直节奏、正文行高与卡片宽度（最大 `min(820px, 100%)`），并补充紧凑态 `.su-bundle-card.is-compact` 样式。
