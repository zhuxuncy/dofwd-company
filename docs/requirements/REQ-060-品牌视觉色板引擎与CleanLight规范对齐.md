# REQ-060：品牌视觉色板引擎与 Clean Light 规范对齐

- **阶段**：M51 品牌视觉色板引擎对齐
- **状态**：已实现（构建/单测/集成全绿，待重启 pnpm dev:lan 后实机验证）
- **创建日期**：2026-12-29

## 一、背景与实测依据

用户要求 AIRumo 的推广配图、封面与视觉规范与实际 Web 应用 `https://airumo.cn/app/#/creator-plaza`（`data-airumo-theme="light"`，`data-airumo-startup-appearance="clean"`）保持色调与主题一致。

经浏览器实测提取到的精确色板令牌如下：

- **外层应用画布**：`#E9EEF5`（纯色浅灰蓝）
- **主工作区面板**：`#F7F9FC`（圆角 `24px`，极浅冷灰白）
- **扁平细边卡片 / 搜索框**：`#F7F7F8`，描边 `1px solid #E9E9EA`
- **主品牌强调色（按钮/搜索图标）**：`#2B6BFF`（纯白文字 `#FFFFFF`）
- **浅底强调文字 / 图标色**：`#2960DF`
- **柔和冰蓝浅底（选中胶囊/徽章/邀请横幅）**：`#EEF3FF`
- **文字层级**：主标题 `#1F2329` / 正文 `#35383E` / 次级辅助 `#67696D`
- **字体栈**：`Inter, "PingFang SC", "Microsoft YaHei", Arial, sans-serif`
- **典型卡片插画参考色系**：
  - 对话示例卡：`linear-gradient(160deg, #EEF3FF, #F7F7F8)` + `#2B6BFF` 提问气泡
  - 粉彩轻插画卡：薰衣草紫 `#CACBFF`、樱花粉 `#F9CEE3`、丁香紫 `#E6CFEE`；技术类深海蓝 `#153D61` + `#4FB8EB`

## 二、需求范围

### 1. 平台通用品牌视觉色板引擎（`visual-card-renderer.ts`）
- 新增并导出 `BrandVisualPalette` 接口与纯函数 `resolveBrandVisualPalette(theme, brandAccent?)`，作为卡片渲染、Prompt 注入、`company_get_brand_assets` 的唯一真源。
- 升级 `glass` 主题为 Clean Light 视觉结构：
  - 外层 `#e9eef5` 画布内托起 `#f7f9fc` 大圆角（`rx="24"`、`stroke="#e9e9ea"`）主工作区与极淡主色光晕，移除违和的 `#06b6d4` 青色圆斑；
  - 传入任意企业 `brandAccent` 时自动派生和谐的 `accentSoft` / `accentText`（`#2b6bff` 精确映射到 `#eef3ff` / `#2960df`）。
- 其余 3 套主题（`editorial`、`swiss`、`dark_tech`）统一经 `resolveBrandVisualPalette` 派生并保持各自浅/深基调不变；眉标胶囊、编号文字与引用署名改用 `tokens.accentText`。

### 2. 打通 Prompt 注入、`company_get_brand_assets`、`company_design_cards` 与 Harness 规范
- `formatProductProfileForPrompt` 追加精炼的 `品牌视觉规范：...` 行，让总控与 `role_a04` 在上下文中直接看到精确色板与默认主题/字体风格。
- `company_get_brand_assets` 返回 `visualPalette` 以及本公司最新 3 条 `active` 的 `brand_guide` 知识库文档（`brandGuides`，严格按 `enterpriseId` 隔离，单篇正文截断 1200 字）。
- `company_design_cards` 在省略 `theme` 参数时自动继承企业 L1 的 `brandDefaultTheme`（回退 `glass`）。
- `PERSONA_POLICY_VERSION` 升级至 `req060-v1`，`CURRENT_PRESET_SCHEMA` 升级至 `req060-brand-visual-palette-v1`；强化 `role_a04` 与总控在生图/排版前读取 `visualPalette` 与 `brandGuides` 并严格遵循浅色色板（除非用户明确指定其他色系）。
- 契约与品牌视觉包表单文案更新：`glass` 显示名更新为「清爽浅色（Clean Light）」，默认主色占位值改为 `#2b6bff`。

### 3. AIRumo 企业数据落地（本机 Postgres）
- 将 AIRumo（`3065f921-7f18-4e4a-beb9-54d304f5e59e`）`enterprise_product_profiles` 的 `brand_accent` 更新为 `#2b6bff`、`brand_default_theme` 保持 `glass`、`brand_font_style` 保持 `modern_sans`。
- 幂等写入 1 篇 L3 `brand_guide` 知识库文档《AIRumo 品牌视觉与色彩规范（对齐 airumo.cn/app）》，供 `role_a04` 与 `role_a07` 调用检索。

## 三、明确非目标

- 不修改 `dofwd-company` 自身 `apps/web` 的全局 UI 主题皮肤（`tokens.css` 等）。
- 不修改 `Airumo-V5-20261222` 等只读参考目录。
- 不修改既有单测断言（如 `visual-card-renderer.test.ts`）。
- 不执行 `git push`。

## 四、验收标准

1. `resolveBrandVisualPalette('glass', '#2b6bff')` 返回全部精确 Clean Light 色值；其他企业主色（如 `#10b981`）能自动派生和谐的 `accentSoft` / `accentText`。
2. `buildVisualCardSvg`（`glass` + `#2b6bff`）含 `#e9eef5`、`#f7f9fc`、`#e9e9ea`、`#2b6bff`、`#2960df`、`#eef3ff` 且不含旧 `#06b6d4`。
3. `formatProductProfileForPrompt`、`buildRolePersona(role_a04)`、`buildCoordinatorPersona()` 均包含精确视觉色板或 `visualPalette` / `brandGuides` 指引。
4. `company_get_brand_assets` 返回 `visualPalette` 与本企业 `brandGuides` 且严格隔绝其他企业文档；`company_design_cards` 省略 `theme` 时继承企业 `brandDefaultTheme`。
5. AIRumo 数据库 `enterprise_product_profiles` 与 `knowledge_docs`（`brand_guide`）落库核验正确。
6. `pnpm run build && pnpm run typecheck` 全量 12 个包 0 错误，单测与集成测试（`visual-card-renderer`、`req060`、`req059`、`req046-phase3`）全部通过。
