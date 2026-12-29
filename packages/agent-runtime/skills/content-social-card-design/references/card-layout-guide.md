# 原创高清中文卡片设计主题与版式指南

## 一、4 套设计主题
| 主题 ID | 名称 | 适用场景 | 视觉特征 |
| --- | --- | --- | --- |
| `glass` | 清爽浅色（Clean Light） | 产品发布、效率种草、通用 SaaS 封面与截图页 | 浅灰蓝画布 + 扁平细边白卡 + 品牌主色锚点 |
| `editorial` | 杂志编辑风 | 深度观点、品牌故事、复盘心得 | 温润纸感底色 + 纤细分割线 + 克制留白 |
| `swiss` | 瑞士国际栅格 | 硬核干货、清单教程、逻辑拆解 | 纯净灰白 + 粗重强调色块 + 秩序编号 |
| `dark_tech` | 极客深空发布 | B站/横版 16:9 封面、重大更新 | 深石板底色 + 高对比浅字 + 克制光晕 |

## 二、10 种内置版式（前 4 种为离线 Chromium 杂志级默认首选）
1. **`editorial_cover`（杂志主视觉封面 · P1 首选）**：左对齐超大标题 + `highlightWord` 品牌色高亮 + `tags` 胶囊 + 大幅圆角 AI 无字主视觉插画舞台（`heroImageAssetId`）。
2. **`bento_grid`（Bento 功能全景 · P2 首选）**：顶部可选横幅插画 + 柔和色阶 CSS Grid 非对称功能模块卡（`items`：含 `icon` / `badge` / `tone` / `title` / `description`）。
3. **`step_flow`（步骤玩法流程 · P3 首选）**：垂直连接时间轴编号节点 + 清晰步骤卡（`items`），适合「怎么逛 / 怎么上手 / 3 步流程」。
4. **`feature_spotlight`（功能结构拆解 · P3/P4 推荐）**：顶部焦点视觉舞台 + 下方 2–4 条结构化拆解卡片（`items`）。
5. **`screenshot_showcase`（真实截图展示 · 仅用户明确要求贴原图时使用）**：主标题 + 最多 2 行引导副标题 + 自适应比例圆角浏览器窗口框 + 可选下方 1–3 条 `bullets` 大字图注。支持直接传入 `WebP / PNG / JPG` 截图（后端自动将 WebP 无损转为 PNG 后嵌入，零文字重绘、无上下大白边），并支持 `screenshotCrop: { x, y, width, height }` 无损裁切放大桌面宽截图的核心区域（`screenshotFit` 默认 `adaptive`，可选 `cover` / `contain`）。
6. **`cover`（纯字/极简封面）**、`bullet_list`、`comparison`、`quote`、`cta`（均已升级杂志级 HTML 渲染）。

## 三、小红书 3–4 页原创经典组合推荐（方向 A）
- **P1（封面）**：先用 `company_generate_image` 生成无字定制概念插画，再用 `editorial_cover` 排版大标题 + 高亮词 + 标签。
- **P2（功能全景）**：`bento_grid` 拆解 4–6 个真实功能模块（柔和马卡龙色阶 + 矢量图标）。
- **P3（使用方法）**：`step_flow` 用编号时间轴讲清「怎么逛 / 怎么用」。
- **P4（结构拆解或收尾）**：`feature_spotlight` 或 `comparison` / `cta`。
- **出图后必做**：逐页调用 `read_image(file_path=previewFilePath)` 核对文字、截图清晰度与空白框问题；遵守「首版 + 最多 1 次精修（总计 ≤2 轮）」硬止损上限，严禁反复试探主题/比例。
