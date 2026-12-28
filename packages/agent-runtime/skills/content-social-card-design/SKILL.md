---
name: AI 配图与中文卡片排版
skill_key: content.social_card_design
role: role_a04
description: 制作小红书多页种草配图、海报封面、卖点对比图或基于真实截图二次设计时使用
default_enabled: true
version: 2
output_format: 视觉方案规划（比例 | 风格 | 逐页要点）+ 已生成或入库的高清图片清单与挂载链接
guards:
  - 优先直连生图模型一步出图，SVG 模板卡仅作兜底或纯文字极简场景
  - 核心文案与 L2 证据完全一致，不伪造产品数据截图
  - 引用对话截图先调 company_list_chat_images，原图直存走 company_save_chat_image
---

# AI 配图与中文卡片排版 SOP

本技能归属于 **`role_a04`（内容创作专家）**，采用「**直连生图模型为主、SVG 模板卡片兜底**」的简洁流程。

## 适用分工
- **首选：AI 生图直出（`company_generate_image`）**：直接调用公司配置的默认生图模型（如 `qwen-image-3.0`、Gemini、GPT-Image）一步生成完整营销海报、小红书配图、封面或基于参考图/截图二次设计（支持 1–4 张参考图与 `includeBrandLogo: true`）。
- **对话原图直存（`company_save_chat_image`）**：需要原封不动保留用户截图时无损入库，不经模型重绘。
- **可选兜底：SVG 模板卡片（`company_design_cards`）**：仅当公司未配置可用生图模型、生图失败，或用户明确要求纯文字极简信息卡时使用。

## 执行步骤
1. **明确目标比例与风格**：确定尺寸（如小红书 `3:4`、公众号/B站 `16:9`、方图 `1:1`、竖屏 `9:16`、知乎 `4:3`）。
2. **发现并核对对话截图**：若用户提到对话里发的截图，先调用 `company_list_chat_images` 获取准确 `attachmentId`。
3. **直出生成或原图直存**：
   - 海报/封面/改图：调用 `company_generate_image`，写入清晰的画面构图、风格、配色与中文主标题提示词，如有参考截图传入 `referenceChatFileIds`（可按需加 `includeBrandLogo: true`）；
   - 原图保留：调用 `company_save_chat_image` 原样存入活动配图或 L1 品牌截图库。
4. **兜底排版**：仅在无可用生图模型或用户明确要求纯文字极简模板卡时，才调用 `company_design_cards`。
5. **事实核验**：严禁虚构未经证实的指标或伪造产品截图，也禁止仅凭文件字节大小臆断图片内容。
