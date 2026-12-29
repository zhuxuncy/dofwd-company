---
name: AI 配图与中文卡片排版
skill_key: content.social_card_design
role: role_a04
description: 制作小红书多页种草配图、海报封面、卖点对比图或基于真实截图二次设计时使用
default_enabled: true
version: 1
output_format: 视觉方案规划（比例 | 风格 | 逐页差异化要点）+ 视觉自检结果 + 高清图片清单与挂载链接
guards:
  - AI 直出图严格限字（≤1 主标题 12 字 + ≤1 短副标题 16 字），严禁画密集小字/页脚
  - 真实产品界面走 screenshot_showcase 无损嵌入（已支持 WebP 转 PNG），不重绘 UI 文字
  - 出图后必须用 read_image 检查 previewFilePath，并核对图文一致性
---

# AI 配图与中文卡片排版 SOP

本技能归属于 **`role_a04`（内容创作专家）**，默认采用「**AI 无字定制插画 + 离线 Chromium 专业杂志级排版**」（方向 A）——先摸清真实产品，再产出原创设计师级套图；仅用户明确要求展示原始界面截图时才使用 `screenshot_showcase`。

## 视觉路线精准分工（方向 A 默认）
- **路线 A（默认首选）— 原创专业杂志级套图（`company_generate_image` 无字插画 + `company_design_cards` 新版式）**：
  1. 先调用 `company_generate_image` 生成 1–2 张清爽浅色、**无任何文字**的定制概念插画（明确要求 `no text, no words, no letters, no UI screenshots`）。
  2. 再调用 `company_design_cards` 选用专业杂志级版式（`editorial_cover` 杂志主视觉封面 / `bento_grid` Bento 功能全景 / `step_flow` 步骤玩法流程 / `feature_spotlight` 功能结构拆解 / `comparison` 对比 / `cta`），传入 `heroImageAssetId`、`highlightWord`、`tags` 与结构化 `items`（含 `icon`/`badge`/`tone`/`title`/`description`）。**严禁**做成“模糊底图 + 几行字”。
  3. 若需 AI 直出带字概念海报，遵守**严格限字铁律**：最多 1 句大主标题（≤12 字）+ 最多 1 行短副标题（≤16 字），严禁画小号 UI 文字/页脚免责句。
- **路线 B（按需）— 真实产品界面展示页（`company_design_cards(layout="screenshot_showcase")` / `company_save_chat_image`）**：仅在用户明确要求展示原始软件 UI 截图时使用（支持 `screenshotChatFileId` / `screenshotAssetId` / `screenshotBrandAssetId`，后端自动将 WebP 无损转为 PNG 清晰嵌入；画框按原图宽高比自动贴合无上下大白边，可在下方配 1–3 条 `bullets` 大字图注，并支持 `screenshotCrop: { x, y, width, height }` 无损裁切放大重点区域）。严禁将清晰界面交给生图模型重绘文字。

## 按作品目的选版式与图片组企划（REQ-064）
- **先立企划再出图**：凡启用分步创作流程的活动，必须先调用 `company_save_visual_storyboard` 落盘整组企划——写清 `purposeSummary`（创作目的）、`setNarrative`（整组共同表达的主张与递进弧线）、`visualMood`（视觉子风格）、`countRationale`（为什么是这个张数）以及每张槽位的 `role` / `meaning` / `relationToPrev` / `readerTakeaway` / `layout`。
- **以品牌 DNA 为底，按目的选专用版式**：
  - 推广海报 / 活动公告（`promo_poster` · 1 张）：强视觉主海报 **`promo_poster`**；
  - 产品资讯 / 功能上新（`product_news` · 1–3 张）：刊头快讯 **`news_brief`** + 可选 `feature_spotlight` / `cta`；
  - 种草科普 / 场景教程（`tutorial_guide` · 3–6 张）：`editorial_cover` → `bento_grid` → `step_flow` / `feature_spotlight` → `cta`（递进收口）；
  - 对比评测 / 选型指南（`comparison_review` · 3–5 张）：`editorial_cover` → `comparison` → **`stat_highlight`** → `cta`；
  - 观点短评（`short_opinion` · 0–2 张）：`quote` / **`stat_highlight`**。
- **默认去页码 & 单张原位替换**：小红书等平台自带页码角标，**`showPageNumber` 默认为 `false`**，严禁随意印 `01 / 04`；修改某一张成品图时必须传 `replaceAssetId`（单次 1 张）原位替换，自动继承封面标记并清理旧图，严禁删了乱塞。

## 多页构图差异化原则
- 一套 3–5 页的小红书配图必须承担**不同视觉职责**（例如：`P1` `editorial_cover` 主视觉封面 → `P2` `bento_grid` 功能全景 → `P3` `step_flow` 使用步骤或 `feature_spotlight` 卡片拆解 → `P4` `comparison` 对比或 `cta` 收尾）。
- **严禁连续两页复用同一组卡片视觉元素或相同构图**。

## 执行步骤
1. **先体验真实产品**：若要介绍产品功能，先调用 `company_list_product_accounts` 与 `company_explore_product` 亲自逛一遍目标页面（过程观察图仅用于内部理解，严禁直接贴成成品配图）。
2. **明确目标比例与逐页分工**：确定尺寸（小红书 `3:4`、公众号/B站 `16:9`、方图 `1:1`、竖屏 `9:16`、知乎 `4:3`）与每页独立版式。
3. **先画无字插画，再做专业排版**：先调 `company_generate_image` 生成无字主题插画，再调 `company_design_cards` 组装杂志级套图（如需原截图则走 `screenshot_showcase`）。
4. **强制视觉自检与返工硬止损（最多 2 轮）**：每次出图后拿到 `previewFilePath`（或查验已有素材时先调 `company_inspect_image`），在支持视觉的模型下**立即调用 `read_image(file_path=previewFilePath)` 实际查验**：
   - 主标题/副标题有没有错别字、变形或伪文字乱码；
   - `screenshot_showcase` 里的真实截图是否完整呈现（绝非空白框）；
   - 多页之间配色是否统一、构图是否拉开差异。
   **返工硬止损**：单次任务原则上「首版 + 最多 1 次精修（总计 ≤2 轮）」，严禁反复试探主题/比例、刷屏读图或翻找容器系统目录；确认无错字/乱码/空白后立即收口，确有工具边界直接如实说明。
5. **图文一致性与事实核验**：配图定稿后回查活动标题与正文——若画面不再使用截图或改了术语，同步更新文案，杜绝图文打架；严禁伪造产品数据截图。
