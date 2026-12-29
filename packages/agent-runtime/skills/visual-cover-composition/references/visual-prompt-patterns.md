# 封面主视觉构图模式与提示词参考

## 一、4 类通用高点击构图模式
| 构图模式 | 适用主题 | 视觉要点 |
| --- | --- | --- |
| **单一主体聚焦** | 单一功能/实物卖点 | 居中放置核心物件，浅灰/米白柔和背景，顶部或左上预留标题留白 |
| **左右 / 前后反差** | 解决旧痛点对比 | 左暗右明或左杂乱右秩序，中间用简洁线条或留白区隔，一眼看懂变化 |
| **清爽场景隐喻** | 效率、协作、专注力 | 干净桌面、柔和自然侧光、克制点缀 1 个品牌主色物件，忌堆满杂物 |
| **极简几何抽象** | 深度观点/方法论长文 | 磨砂玻璃、圆角卡片层级、柔和渐变光影，卡片内部仅用抽象色块/线条示意 |

## 二、提示词结构公式
`[核心主体与动作] + [环境与材质] + [光线与色温] + [品牌主辅色] + [构图与留白] + [≤1句大主标题+≤1行短副标题]`

## 三、AI 生图防乱码限字红线 & 负向约束
- **严格限字**：每张直出图最多 **1 句大主标题（≤12 字）+ 最多 1 行短副标题（≤16 字）**。
- **严禁写入提示词**：搜索框提示灰字、多枚分类小胶囊文字、卡片内细碎介绍文字、页脚免责说明、数字报表。
- **通用负向约束**：`no tiny text, no dense UI labels, no footer disclaimer text, no watermark, no garbled letters, no fake dashboard numbers, no cluttered background, no oversaturated neon, no distorted hands`

## 四、风格预设、多页差异化与真实截图配合
- 平台内置 16 套营销风格预设（`VISUAL_IMAGE_STYLE_PRESETS`），如 `liquid_glass`（浅色液态玻璃）、`pastel_desk`（莫兰迪桌面）、`editorial_film`（杂志编辑胶片）、`swiss_geometry`（瑞士抽象几何）、`gradient_mesh`（柔和极光背景）等，可直接指定 `stylePresetId`。
- **封面直出 + 内页真截图**：封面优先用 `company_generate_image` 一步直出（限字 + 高网感构图）；内页需要清晰展示软件界面时，直接交由 `company_design_cards(layout="screenshot_showcase")` 无损嵌入原始截图（后端已自动将 WebP 转 PNG），绝不强迫生图模型重绘密集 UI。
- **多页构图差异化**：同一活动做多张海报时，须为每页指定不同视角与视觉元素，避免连续两页出现“同一组斜卡片换个标题”。
- **出图后必看自检**：拿到 `previewFilePath` 后立即调 `read_image` 检查错别字、乱码与构图质量。
