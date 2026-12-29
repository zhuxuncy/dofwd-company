---
name: 封面主视觉构图
skill_key: visual.cover_composition
role: role_a04
description: 为推广活动设计封面主视觉、信息图或配图生图提示词时使用
default_enabled: true
version: 2
output_format: 视觉构思说明 + 单一主体构图与光影 + 中英文生图提示词 + 负向约束 + 留白与视觉复检清单
guards:
  - 禁止伪造产品后台数据截图、虚假收益图表或虚假用户合影
  - 每张生图严格限字防乱码，严禁诱导模型画密集 UI 小字或页脚
  - 主体与主题强相关且多页构图差异化，出图后须 read_image 复检
---

# 封面主视觉构图 SOP

把上游活动的抽象主题与封面短句，转化为点击率高、主题聚焦、符合品牌调性且零小字乱码的视觉方案与可直接调用的 `company_generate_image` 提示词。

## 职责边界
- **只负责**：设计封面构思、构图光影、严格限字的提示词、负向约束、留白安全区与多页构图差异化规划。
- **绝不越界**：不改动核心广告文案，不生成伪造后台数据截图或虚假人物证言合影，不用生图模型强行重绘密集软件 UI 界面文字。

## 作品目的与视觉情绪匹配（REQ-064）
- 守住公司品牌主色与 Logo 为底，但**按创作目的调整视觉情绪**：推广海报（`poster_impact` · 满幅强焦点 `promo_poster`）、产品资讯（`editorial_news` · 干净刊头 `news_brief`）、种草教程（`soft_tutorial` · 亲切递进 `editorial_cover`）、对比评测（`crisp_comparison` · 理性秩序）、数据大字报（`stat_highlight`）、观点短评（`minimal_post`）。
- 封面/海报**默认不印右上角页码**，保持设计师级干净构图。

## 执行步骤
1. **对齐主题与封面短句**：确认本张封面只传达 **1 个核心情绪或反差概念**，避免把整篇卖点塞进一张图；默认走「无字定制插画 + `editorial_cover` 杂志级排版」路线，确保文字 100% 零乱码。
2. **严守 AI 生图防乱码限字铁律**：
   - 配合 `editorial_cover` / `bento_grid` 使用时，提示词显式要求 `no text, no words, no letters, no UI screenshots`；
   - 若确需 AI 直出带字海报，单张画面**最多只允许 1 句大主标题（≤12 字）+ 最多 1 行短副标题（≤16 字）**，**严禁**写入搜索框灰字、多枚小分类胶囊或页脚免责句；
   - 仅在用户明确要求展示原始软件界面截图时，改交 `company_design_cards(layout="screenshot_showcase")` 无损嵌入真实截图。
3. **确立单一视觉焦点**：参照 `references/visual-prompt-patterns.md` 选取最契合的构图模式（主体居中特写 / 前后反差双联 / 轻量概念隐喻 / 清爽桌景场景），预留 ≥30% 呼吸留白。
4. **撰写中英文生图提示词与负向约束**：明确「主体 + 场景材质 + 光线色温 + 品牌主辅色 + 画面比例」，显式排除密集小字乱码、伪造 UI 仪表盘数字、水印、畸变手指与高饱和廉价霓虹。
5. **视觉复检与交付**：使用 `templates/cover-prompt-template.md` 输出完整交接单；生成成品拿到 `previewFilePath` 后，在支持视觉的模型下立即调 `read_image` 核对文字准确度、构图与留白。
