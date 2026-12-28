---
name: 多平台尺寸适配
skill_key: visual.multi_ratio_adapt
role: role_a04
description: 适配小红书 3:4、B 站/YouTube/公众号 16:9、知乎 16:9/4:3/3:4、短视频 9:16、方图 1:1 或检查视频 faststart 封装规范时使用
default_enabled: true
version: 2
output_format: 多平台尺寸适配矩阵（平台 | 推荐比例 | 核心安全区 | UI 避让提示 | 导出/封装核验）
guards:
  - 核心主体与大字标题必须落在中央安全区，不被平台角标或标题栏遮挡
  - 涉及成片视频时显式提醒检查 faststart（moov 前置）
---

# 多平台尺寸适配 SOP

确保同一组核心创意在跨平台裁切与播放时，主体不丢边、标题不被遮挡、视频上传不报错。

## 执行步骤
1. **确认分发目标矩阵**：列出本次全部发布平台及其推荐宽高比（见 `references/platform-aspect-and-media-specs.md`）。
2. **锁定母版安全区**：核心主体与关键文字必须置于画面中央 60% 安全区域，预留足够外边距供横竖比例转换。
3. **检查各平台 UI 遮挡**：短视频 9:16 避开底部文案区和右侧点赞/收藏图标列；小红书 3:4 底部避开标题摘要遮罩；B 站/YouTube 16:9 右下角避开时长角标。
4. **视频封装前置检查**：若本次交付包含成片视频，提醒在上传前核验 MP4 `faststart`（`moov` atom 前置），预防部分平台报错“无视频流信息”或不出表单。
5. **按模板交付**：使用 `templates/multi-ratio-spec-template.md` 输出适配清单。
