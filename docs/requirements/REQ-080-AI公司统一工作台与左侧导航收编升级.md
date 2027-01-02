# REQ-080 · AI 公司极简工作台（Codex × Claude Code 范式）、左侧导航收编与活体办公室移除

- **阶段**：M71 AI 公司极简工作台重构、左侧导航收编与发布闭环修复
- **状态**：已实现（自动化测试与构建全绿，待浏览器实机复验）
- **依据**：
  - `jeff/企业经营管理与决策治理架构建议书.md`（V1.1，§01–§09、§16–§23）
  - `jeff/DOFWD-Design-System.md`（1.0）
  - 2026-12-31 实机走查与 Codex × Claude Code 极简 OPC Demo 确认结论，承接 `REQ-067` / `REQ-072` / `REQ-074` / `REQ-076` / `REQ-077` / `REQ-079`，正式下线 `REQ-078` 活体办公室主舞台

## 1. 需求背景与核心决策

实机走查与交互原型评审确认以下结构性调整：

1. **彻底摒弃“驾驶舱 / KPI 四卡片 / 6 宫格步骤墙”的 ERP 心智**，全面转向 **Codex × Claude Code 极简工作空间范式**：
   - 外层左侧导航 + 中间执行轨迹与幕僚长对话流 + 右侧常驻成品预览区（Artifact Pane）；
   - 过程步骤默认折叠为单行时间线（点击展开 3 行结论与操作），成品（图文幻灯片、文案、发布链接回填、策略/调研文档、真实渠道数据）常驻右侧直出；
   - 零 KPI 卡片、零嵌套大卡片墙、零多层 Tab 迷宫。
2. **正式移除“活体办公室（PixiJS 2.5D 主舞台）”**：确认对经营决策与成果审阅无实质作用，彻底清理 `pixel-office/`、`OperatingHqStage.tsx` 及 `OperatingResultsCharterView.tsx`，降低前端复杂度与包体开销。
3. **左侧导航 7 项 + `待我处理` 收编为 3 个顶级入口**，并保留独立紧急停派通道（`⌘.`）。
4. **修复「已批准 ≠ 已发布」闭环**：在右侧成品预览区直接承接 7 图轮播预览、灯箱放大、一键复制文案、打包下载与真实发布链接回填（`POST /api/enterprises/:enterpriseId/campaigns/:campaignId/publish-url`），回填前持续标示为「已过审 · 尚未发布」，回填后自动触发巡检唤醒观察节点并刷新全局唯一待办红点。

## 2. 信息架构与功能范围

### 2.1 左侧导航收编（3 顶级入口 + 临时对话 + 独立急停）

| 入口位置 | 名称 | 路由 | 职责与边界 |
| :--- | :--- | :--- | :--- |
| **主入口 ①** | **`AI 公司`** | `/app/c/:enterpriseId/operating`（及 `/:goalId`） | 从 `/app` 进入企业后的默认着陆页。挂载**全局唯一聚合待办红点**（待拍板节点 + 待决策 + 待发成品 + 资源冲突/未核验回执 + 个人跟进） |
| **主入口 ②** | **`作品与资料`** | `/app/c/:enterpriseId/works` | 合并台账（4 Tab：`推广作品` / `渠道与效果` / `调研与文档` / `产品与知识库`），全量兼容旧路由 `/campaigns`、`/analytics`、`/spaces`、`/product` |
| **主入口 ③** | **`公司管理`** | `/app/c/:enterpriseId/company-admin` | 合并治理配置（5 Tab：`公司章程` / `AI 员工` / `成员与项目` / `模型配置` / `审计与记录`），全量兼容旧路由 `/governance-hub`、`/models`、`/team`、`/projects`、`/audit` |
| **临时对话轨** | **`+ 新建对话` & 对话记录** | `/app/c/:enterpriseId` | 定位为临时单次问答或单次改稿，保留原有线程管理能力 |
| **独立紧急通道** | **紧急停派 / 接管** | 侧栏底部独立按钮 + 全局 `⌘.` 快捷键 | 遵循 Jeff §06 红线：独立于业务页与深层菜单，随时直达 `EmergencyModal` |

取消独立的「待我处理」侧栏菜单项；同步更新 `App.tsx` 顶栏标题、`EnterprisesHubPage.tsx` 默认跳转与 `CommandPalette.tsx` 快捷命令。

### 2.2 「AI 公司」极简工作台布局（左流 · 右成品）

取消顶部 3 视图切换与 KPI 卡片，主画布精简为 **极简顶栏 + 左右双栏（窄屏单栏可切换）**：

1. **极简顶栏（`OperatingTopBar.tsx`）**：
   - 左侧：事项/目标快速切换胶囊（带状态色点：橙=等你处理、蓝=运行中、绿=观察中）+ `+ 新事项`；
   - 右侧：安静的一行成本与预算摘要（如 `本月 ¥7.43 · 本目标 ¥0.20/¥60`）、暂停/恢复、目标设置、巡检刷新、以及「收起/展开成品栏」按钮。
2. **中间列 · 执行轨迹与幕僚长对话流（`OperatingStreamPane.tsx`）**：
   - **内联关键告警条（仅存在真实异常/决策/陈旧数据时显示）**：
     - 治理决策（`GovernanceDecisionView`）：内联批准/驳回；
     - 资源冲突（`ResourceConflictView`）与外部未核验回执（`ExternalReceiptView`）：内联核验解除；
     - 渠道数据陈旧告警（`channelFreshnessAlert`）：诚实提示滞后时长，提供一键跳转/同步；
   - **折叠执行轨迹（Claude Code Tool-Call 风格）**：
     - 按步骤顺序以单行呈现（状态图标 + 序号 + 标题 + 岗位/耗时/质检分 + 展开箭头）；
     - 默认折叠，点击展开 3 行结论摘要、快捷操作（运行 / 重置 / 重发 A09 审查 / 跳转到右侧查看完整日志或成品）；
   - **幕僚长当前指引与内联操作区**：
     - 由纯函数 `buildBossGuidanceBanner` 生成大白话结论（待拍板 / 待发回填 / AI 推进中 / 观察等待 / 数据滞后）；
     - 遇到卡点节点时直接内联展示审批条（批准放行 `autoAdvance: true` / 提意见微调 / 跳过此步）；
     - 遇到已过审待发成品时直接内联提示「审核通过 ≠ 已发布」，一键聚焦右侧预览与链接回填框；
     - 展示近期 `/btw` 问答记录与最新战报结论；
   - **底部统一输入框（`AppInput`）**：
     - 提供快捷提问胶囊（如“现在做到哪一步了？”、“预算还剩多少？”、“有没有卡住或待我拍板的事？”）；
     - 默认走只读旁路 `/btw` 询问（绝不打断正在运行的 AI）；支持一键切入「纠偏/沉淀原则」或打开正式干预抽屉。
3. **右侧列 · 常驻成品预览区（`OperatingArtifactPane.tsx`，复用可拖拽/宽屏/收起外壳 `OperatingSplitInspector`）**：
   - 顶部紧凑 Tab 按当前目标动态呈现：
     - **`图文成品`**（默认优先定位到当前目标最新推广稿）：7 图滑动轮播 + 高清灯箱（`AppImageLightbox`）+ 完整正文展示 + 一键复制文案 + 打包 ZIP 下载 + **真实发布链接回填框**（调用 `POST /campaigns/:id/publish-url`，严格区分「已过审未发布」与「已发布」；若处于 `in_review`/`draft` 亦支持直接提交审校确认或回填链接）；
     - **`步骤详情`**（复用并精简 `OperatingNodeInspector`）：白盒执行日志、可折叠底层推理、A09 审查记录、批注与实时插话纠偏；
     - **`调研与文档`**：按需溯源查看该目标产出的策略、调研与产品核验 Markdown 文档及附件下载；
     - **`真实数据`**：诚实展示渠道真实曝光/互动/粉丝与最后同步时间，滞后时明确标示「待核实」并提供**一键调用真实渠道同步接口**（`POST /channels/accounts/:id/sync`）；
     - **`选题板`**：复用目标 `backlog` 队列管理，不丢既有能力。

### 2.3 两个合并台账页（100% 复用既有成熟面板）

- **`WorksHubPage.tsx`（`/app/c/:enterpriseId/works`）**：4 Tab
  - `publish`（推广作品：`CampaignPublishPanel`）
  - `channels`（渠道与效果：`CreatorChannelsPanel` + `InsightsAndCostPanel` 子切换）
  - `docs`（调研与文档：`MemberSpacesTab`）
  - `product`（产品与知识库：`ProductProfileTab`）
- **`CompanyAdminHubPage.tsx`（`/app/c/:enterpriseId/company-admin`）**：5 Tab
  - `charter`（公司章程：`GovernanceRulesPanel`）
  - `ai-staff`（AI 员工：`AiStaffTab`）
  - `team`（成员与项目：`MembersTab` + `ProjectsTab` 子切换）
  - `models`（模型配置：`CompanyModelSettings`）
  - `audit`（审计与记录：`AuditTab` + 页头直达 `EmergencyModal`）

### 2.4 清理清单（删除无用活体办公室、伴随宠物模块及旧视图）

- 删除 `apps/web/src/pages/app/operating-hub/pixel-office/` 目录（`PixiOfficeStage.tsx`、`iso-office-engine.ts`、`iso-office-engine.test.ts`、`pixel-art-atlas.ts`）
- 删除 `apps/web/src/pages/app/operating-hub/OperatingHqStage.tsx`（将 `STARTER_PLAYBOOKS` / `PlaybookPreset` 迁移至 `hq-helpers.ts`）
- 删除 `apps/web/src/pages/app/operating-hub/OperatingResultsCharterView.tsx` 与 `OperatingCockpitPane.tsx`
- 同步从 `apps/web/package.json` 的 `test` 脚本中移除 `iso-office-engine.test.ts`
- **全仓移除伴随/桌面宠物模块（保留历史 DB 迁移文件确保升级兼容，保留共享 `CompanyEventEmitter`）**：
  - 删除 `apps/pet-desktop/`、`packages/pet-engine/`
  - 删除 `apps/web/src/components/pet/`、`apps/web/src/pages/pet/`、`apps/web/src/styles/pet.css`，移除 `AgentChatWorkspace`、`SettingsModal`、`App.tsx`、`main.tsx` 及 `apps/web/package.json` 中全部宠物引用
  - 删除 `apps/api/src/routes/pet.ts`、`apps/api/src/test/req054-pet-companion.test.ts`、`apps/api/src/test/req055-company-event-feedback.test.ts`，解除 `apps/api/src/app.ts` 路由挂载并同步精简根 `package.json` 脚本
  - 删除孤立的 `packages/governance/src/pet-{crypto,rules,service}.ts`（及 `pet-rules.test.ts`）、`packages/contracts/src/pet.ts`、`packages/db/src/schema/pet.ts`
- **清理旧导航壳子与死代码**：
  - 删除 `AnalyticsTab.tsx`、`CampaignsTab.tsx`、`GrowthHubTab.tsx`、`GovernanceHubTab.tsx`、`OverviewTab.tsx`（`/overview` 重定向至 `../operating`）、`MyTasksPanel.tsx`（及 `AgentChatWorkspace` 里的 `showingTasks` 状态）、`OperatingGoalSettingsDrawer.tsx`、`dag-layout.ts`/`dag-layout.test.ts`
  - 精简 `operating-hq.css`（清理 730 行旧驾驶舱/看板/活体办公室死样式）与 `hq-helpers.ts` 孤立旧函数，并将 `tool-extractors.ts` 的「打开待我处理」旧跳转更新为「前往 AI 公司」

## 3. 约束红线

- 严禁修改只读参考目录（`Airumo-V5-20261222`、`dofwd-assistant`、`Airumo_V4.2`、`Airumo-V5-preview`、`dofwd-company/jeff/`）与冻结的 `REQ-047` 后端 / `PERSONA_POLICY_VERSION`。
- 严格遵循 `REQ-067`：`operating-hub/` 内零原生 `<input>` / `<textarea>` / `<select>` / `checkbox` / `date`，零无效 `spin` 动画（统一用 `.app-spin-icon`）。
- 严格遵循自适应布局规范：零写死容器宽高、流式分栏比例、明暗主题纯语义色、请求失败绝不显示为零、无真实样本绝不虚构指标。
- 未经明确要求不执行 `git commit` / `git push`。

## 4. 验收标准

### 自动化验证
- [x] `hq-helpers.test.ts` 覆盖：
  - 统一聚合待办计数与分项分离（待拍板节点 / 治理决策 / 待发成品 / 冲突与未核验回执 / 渠道陈旧）；
  - `buildBossGuidanceBanner` 覆盖待决策、待发回填、AI 运行中、观察等待、数据陈旧及无目标场景；
  - `resolveOperatingGoalCampaigns` 正确关联并识别「已过审未发布」与「已发布」推广稿；
  - `buildGateDecisionPayload` 始终保持 `autoAdvance: true`。
- [x] `pnpm -C dofwd-company --filter @dofwd-company/web test`（含 `REQ-067` 静态守卫）全绿（30/30）。
- [x] `pnpm -C dofwd-company --filter @dofwd-company/web build` 与 `pnpm -C dofwd-company typecheck`（12/12 包）全绿。

### 人工浏览器复验
- [ ] 左侧仅展示 `+ 新建对话` + `AI 公司`（唯一聚合红点）+ `作品与资料` + `公司管理` + 对话记录 + 底部独立「紧急停派 (`⌘.`)」；无独立 `待我处理`，无「活体办公室」入口。
- [ ] 从 `/app` 进入企业默认落地 `AI 公司`；主界面呈极简左流 + 右成品布局，零 KPI 卡片墙与零 6 宫格卡片。
- [ ] 中间步骤折叠为单行轨迹，点击可展开结论并联动右侧成品/日志；底部输入框可直接 `/btw` 提问而不打断任务。
- [ ] 右侧直接展示当前目标的 7 图小红书《3个AI反而更累？4步告别复制粘贴》，明确标注「已过审 · 尚未发布」，支持翻图、灯箱放大、复制正文、回填真实链接，回填后自动触发巡检并刷新全局红点。
- [ ] 渠道数据陈旧时诚实提示滞后时长，点击「立即同步真实数据」可触发真实同步。
- [ ] `作品与资料`（4 Tab）、`公司管理`（5 Tab）及全部旧路由访问正常；明暗主题与 `1920×900` / `1440×900` / `390×844` 无横向溢出。
