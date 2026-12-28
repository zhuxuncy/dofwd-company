# 封面主视觉构图模式与提示词参考

## 一、4 类通用高点击构图模式
| 构图模式 | 适用主题 | 视觉要点 |
| --- | --- | --- |
| **单一主体聚焦** | 单一功能/实物卖点 | 居中放置核心物件，浅灰/米白柔和背景，顶部或左上预留标题留白 |
| **左右 / 前后反差** | 解决旧痛点对比 | 左暗右明或左杂乱右秩序，中间用简洁线条或留白区隔，一眼看懂变化 |
| **清爽场景隐喻** | 效率、协作、专注力 | 干净桌面、柔和自然侧光、克制点缀 1 个品牌主色物件，忌堆满杂物 |
| **极简几何抽象** | 深度观点/方法论长文 | 磨砂玻璃、圆角卡片层级、柔和渐变光影，避免生成密密麻麻伪文字 |

## 二、提示词结构公式
`[核心主体与动作] + [环境与材质] + [光线与色温] + [构图与留白位置] + [相机/渲染风格]`

## 三、通用负向约束清单
- `no text, no watermark, no garbled letters, no fake dashboard numbers, no cluttered background, no oversaturated neon, no distorted hands`

## 四、精选风格预设与参考图垫图（Image-to-Image）
- 平台内置 16 套营销风格预设（`VISUAL_IMAGE_STYLE_PRESETS`），如 `liquid_glass`（浅色液态玻璃）、`pastel_desk`（莫兰迪桌面）、`editorial_film`（杂志编辑胶片）、`swiss_geometry`（瑞士抽象几何）、`gradient_mesh`（柔和极光无字底图）等，推荐直接指定 `stylePresetId`。
- 同一活动需保持多张配图画风统一时，可传入 `referenceAssetId`（同活动已有配图）或 `referenceWorkspaceFileId`（工作空间截图/素材）做参考图垫图与多轮改图。
- 若画面包含清晰中文大字、对比表或步骤清单，**先用 AI 生成无字底图，再转交 `content.social_card_design` 叠加高清中文排版**。
