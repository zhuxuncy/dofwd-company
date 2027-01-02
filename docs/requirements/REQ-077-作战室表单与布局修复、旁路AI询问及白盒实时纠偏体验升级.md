# REQ-077 · 作战室表单与布局修复、旁路 AI 询问及白盒实时纠偏体验升级

- **阶段**：M68 经营作战室交互打磨、旁路只读问答与可观测实时纠偏
- **状态**：已实现（自动化测试全绿，待重启 `pnpm dev:lan` 浏览器复验）
- **依据**：2026-12-31 真实浏览器走查截图、用户 5 项问题反馈与 `/plan /grill-me` 对齐方案，承接 `REQ-067` / `REQ-074` / `REQ-075` / `REQ-076`

## 1. 需求范围与目标

本次围绕真实浏览器走查暴露的 5 类体验与能力缺口，完成表单样式统一、作战室高宽布局修正、只读旁路 AI 询问（对齐 Antigravity `/btw` 体验）、运行中节点白盒实时纠偏升级，以及暂停恢复后的自动续跑闭环。

### 模块 A：基础表单组件样式修复与管理规则文案去技术化

- **问题根因**：
  1. `apps/web/src/design-system/system.css` 中 `.df-ui :focus-visible` 权重覆盖了 `apps/web/src/styles/ui.css` 内 `.app-input-inner` / `.app-textarea-inner` 的 `outline: none`，导致聚焦时出现“圆角外框套直角黑框”的双层边框。
  2. `.app-select-trigger` 写死 `width: 100%`，在横向行容器（选题池优先级、作战室顶栏模式切换等）中强制撑满整行并挤换行。
  3. 管理规则页右侧「生效边界与冲突预演」残留开发术语（如 `POST 发布`），且较窄视口下顶部提示文案存在换行与裁切风险。
- **必须实现的行为**：
  - 在 `.df-ui :focus-visible` 中排除自定义表单内层输入元素（`.app-input-inner`、`.app-textarea-inner`、`input`、`textarea`），统一由外层 `.app-input-wrap:focus-within` / `.app-textarea-wrap:focus-within` 渲染平台一致的柔和聚焦环。
  - 为 `AppSelect` 增加紧凑自适应宽度模式（如 `fitContent?: boolean` 或 `.app-select-trigger.is-fit`），表单独占行仍默认撑满，顶栏与行内紧凑排布时按内容自适应宽度。
  - 将 `GovernanceRulesPanel.tsx` 中 `POST 发布` 等开发术语替换为自然中文表达（如「推广页发布、聊天内直接发布、确认闸门发布」），并修复较窄视口下顶部提示文字的换行与防裁切。

### 模块 B：一屏现代轻模拟经营「AI 公司总部大厅」重构与 A09 独立质检席

- **问题根因**：
  1. 原两层页面（经营总览 3 Tab + 作战室 3 Tab）导致表单、卡片、按钮堆叠杂乱，用户难以一眼看清公司正在干什么、谁在等拍板、产出了什么真实成果。
  2. 原 `.ophub-room-body` 缺少 `display: flex; flex-direction: column;` 导致高度截断；顶栏 `AppSelect` 强制撑宽导致折三行；三个 Tab（团队大厅 / 任务看板 / 经营日报）宽窄与风格割裂。
  3. 「AI 团队实时工位」仅按主办岗位分组，跨步骤承担独立红线质检的「A09 独立审查」缺失；工位「执行中」出现双图标叠加；右下角悬浮瓦力遮挡内容。
- **必须实现的行为**：
  - **统一一屏总部大厅**（`OperatingHqPage`）：`/operating` 与 `/operating/:goalId` 均指向同一套一屏微缩办公室大厅（适配浅/深色主题与个人主题色），告别两层跳转与三 Tab 割裂。
  - **顶部单行 HUD**（`OperatingHqHud`）：目标切换/+新建、可视化预算进度条、紧凑管控模式下拉、暂停/恢复一键切换、`/btw` 问总控与设置。
  - **中央动态工位区与任务交接光流线**（`OperatingHqStage` + `OperatingHqCharacters`）：原创扁平矢量插画角色；展示总控大工位、本轮参与岗位工位、**常驻「A09 独立质检席」**（审查中亮起单一旋转图标与光束直指被审工位，展示真实已审/通过次数；暂未触发显示待命）；空闲岗位轻收在休息区；每个工位提供头顶实时气泡与**基于真实完工数和 A09 均分的熟手徽章**（绝不编造 XP/等级，无样本显示「暂无样本」）。
  - **四角 4 个实体可点设施**（`OperatingHqDrawers`）：
    1. **老板批示台**（`待我处理`：规则发布审批 + 卡点拍板 + 资源冲突 + 外部停止回执；`公司战报`：原经营日报升级现代卡片）；
    2. **成果展厅**（已发作品预览、渠道数据、本月模型花费明细）；
    3. **公司章程墙**（复用 `GovernanceRulesPanel`，文案去技术化）；
    4. **选题灵感板**（高优便签预览 + 复用 `OperatingBacklogDrawer`）。
  - **底部极细本轮进度胶囊条**（`OperatingHqProgressBar`）：平时只占一行显示 `第 X 轮 · M/N 步`，点击向上展开完整响应式流水线与五列看板（无硬切与 1220px 溢出）及规划依据快照。
  - **聚焦式员工工作台浮窗**（`OperatingStaffModal`）：顶部角色与真实履历徽章 → 中间实时思考/阶段输出 + 可展开工具日志（含结果预览与红色报错详情）→ 底部常驻双模式对话栏（`只问一句 /btw` vs `插话纠偏`），并保留原地产出预览、灯箱与拍板能力。
  - **游戏开局式新建目标向导**（`OperatingGoalWizardModal`）：空大厅总控迎宾态 + 3 个一键开局剧本卡 + 3 项核心必填，排期/KPI/原则收进折叠「高级排期与原则」。
  - **悬浮瓦力自动收起**：在 `/operating*` 页面自动隐藏全局悬浮瓦力（切回聊天和其他工具页照常显示）。
  - 修复 `.ophub-room-body` flex 布局以避免遗留容器截断。

### 模块 C：中途干预「询问 / 建议」升级为 Antigravity `/btw` 风格只读旁路 AI 问答

- **问题根因**：当前 `packages/governance/src/intervention-service.ts` 对 `inquiry` 与 `suggestion` 仅返回写死模板字符串，未调用模型，且直接暴露英文状态枚举 `'active'`。
- **只读零副作用铁律**：
  - `inquiry`（询问）和 `suggestion`（建议）绝不修改 `operating_goals.status`、绝不递增 `control_revision`、绝不暂停或打断任何在途节点、不写入正式调整批注、不触发任何外部发布动作。
- **必须实现的行为**：
  - 在 `apps/api/src/routes/interventions.ts` 处理 `inquiry`（及 `suggestion` 反馈）时，实时汇总当前目标只读上下文：目标基本信息与中文状态、预算已耗/上限/余额、当前活跃轮次全部节点状态与已完成摘要、正在执行节点的最新实时活动流（`getSessionActivityFeed`）、近期批注与未核实外部回执。
  - 通过现有 `ModelGatewayClient` 发起一次无工具权限的轻量只读单轮问答（独立于正在运行的 DSH 会话，带短超时保护，默认约 15 秒），直接针对老板的具体提问用自然中文回答，前端支持 Markdown 展示。
  - 将问答结果持久化写入 `governance_interventions.response_summary` 并返回前端。
  - **诚实降级**：当企业未配置可用模型、或模型调用超时/失败时，优雅降级为中文结构化实时快照（严禁暴露 `'active'` 等英文原词），并明确标注为「当前实时快照（模型暂未响应）」。

### 模块 D：运行中节点「实时插话纠偏」的白盒可观测体验升级

- **问题根因**：
  1. 后端 `apps/api/src/dsh/manager.ts` 在整理实时活动流时丢弃了 `tool/result` 中的内容与报错详情，对 `assistant/message` 只截取前 140 字且未提取 `thinking` / `reasoning` 思考块，未回显已注入的实时纠偏消息，且遗漏 `todo_write`、`search_episodes`、`list_workspace_items`、`read_workspace_item`、`list_tasks` 等常见工具的中文名。
  2. 前端 `OperatingNodeDrawer.tsx` 的「执行轨迹」Tab 未渲染 `lastAssistantText`，步骤项无法展开查看查询结果或失败原因，老板无从判断 AI 是否跑偏。
- **必须实现的行为**：
  - **后端实时活动流丰富化**（`packages/contracts/src/operating-hub.ts`、`apps/api/src/dsh/manager.ts`）：
    - 补齐 `TOOL_LABELS`，覆盖 `todo_write`、`search_episodes`、`list_workspace_items`、`read_workspace_item`、`list_tasks` 等常见工具的中文人话名称。
    - 扩展活动流步项字段（可选 `inputSummary`、`resultPreview`、`errorDetail`）及顶层可选字段 `latestThinkingText`，保持对既有调用方与历史测试向后兼容。
    - 提取 `tool/result` 中 `ev.data.message.content` 的可读结果摘要与真实失败原因（修复红叹号步骤无报错详情的问题）。
    - 提取 `assistant/message` 中的 `thinking` / `reasoning` 思考内容与完整 `text` 阶段文字输出（不再硬截断 140 字）。
    - 解析并保留已注入的实时纠偏消息（`user/message` 或 steer 标记）进入时间线，让老板清楚看到自己的插话已入队并对比后续方向变化。
  - **前端运行中抽屉重构**（`apps/web/src/pages/app/operating-hub/OperatingNodeDrawer.tsx`）：
    - 顶部展示 **「AI 当前思考与阶段内容」** 实时预览区（Markdown 渲染最新思考与阶段输出）。
    - 中间展示 **「执行步骤（可点击展开）」**：默认简洁呈现中文步骤，点击任意一条可展开查看输入参数要点、返回结果摘要或红色报错详情；老板的实时纠偏消息以独立气泡嵌在对应时间点。
    - 底部固定 **「实时插话纠偏」** 输入区，发送成功后立即在时间线回显，且抽屉底部保留安全留白避开悬浮宠物。

### 模块 E：目标恢复运转、切换管控模式与调高预算后的自动续跑闭环

- **问题根因**：
  1. `PATCH /api/enterprises/:enterpriseId/operating-hub/goals/:goalId`（横幅「恢复运转」/设置修改状态、管控模式或预算上限）与 `POST /api/enterprises/:enterpriseId/operating-hub/goals/:goalId/intervene`（中途干预 `intent: 'resume'`）仅更新数据库 `operating_goals.status = 'active'`，未重新触发 `advanceOperatingCycleAutoPilot`，导致暂停期间收尾完成后被拦停的活跃轮次在恢复后永久滞留不动。
  2. `apps/api/src/app.ts` 注册干预路由时未注入 `dsh` 调度句柄，使 `resume` 无法唤醒后续步骤。
  3. `apps/api/src/services/operating-hub-runner.ts` 在 `step_approval` 闸门暂停时误用了「本轮未包含策略节点，请先确认方向后再自动生成内容草稿。」旧提示语。
- **必须实现的行为**：
  - 在 `apps/api/src/routes/operating-hub.ts`（`PATCH /goals/:goalId` 将目标恢复为 `active`、切换 `controlMode` 或调高 `budgetCapRmb` 且目标处于 `active` 时）与 `apps/api/src/routes/interventions.ts`（`intent === 'resume'` 成功后），异步遍历该目标当前活跃轮次并触发 `advanceOperatingCycleAutoPilot`，立刻接续推进已就绪的 `pending` / `needs_revision` 步骤（若目标仍处于暂停、存在待人工拍板节点或已无可执行步骤，则安全保持幂等空操作，绝不重放已完成步骤）。
  - 在 `apps/api/src/app.ts` 向 `registerInterventionRoutes` 注入 `dsh`（及旁路问答所需的 `gateway`），打通恢复唤醒与旁路 AI 询问能力。
  - 修复 `apps/api/src/services/operating-hub-runner.ts` 中 `gateReason === 'step_approval'` 的中文卡点提示语为「当前为每步确认模式，请先确认本步安排后再放行执行。」。

## 2. 约束红线

- 不修改只读参考目录（`Airumo-V5-20261222`、`dofwd-assistant`、`Airumo_V4.2`、`Airumo-V5-preview`、`dofwd-company/jeff/`）以及冻结的 `REQ-047` 遗留后端与 `PERSONA_POLICY_VERSION`。
- `packages/contracts` 保持纯浏览器安全（零 `node:*` 导入）。
- 严格遵循 `REQ-067` 零原生 `<select>` / `checkbox` / `date` 控件规范与 `.app-spin-icon` 动效规范。
- 旁路 AI 询问严禁带工具调用或修改任何控制状态；模型不可用时必须诚实降级，不得编造进度或虚构数字。
- 不执行未授权的 `git commit` / `git push`。

## 3. 拟改动范围清单

- `packages/contracts/src/operating-hub.ts`（扩展活动流可选字段，向后兼容）
- `apps/api/src/dsh/manager.ts`（补全工具中文名、提取思考/完整正文/工具结果/报错/纠偏气泡）
- `apps/api/src/app.ts`（向 `registerInterventionRoutes` 注入 `dsh` 与 `gateway` 依赖）
- `apps/api/src/routes/operating-hub.ts`（`PATCH /goals/:goalId` 恢复/切换管控模式/调高预算后自动唤醒活跃轮次推进）
- `apps/api/src/routes/interventions.ts`（`inquiry`/`suggestion` 接入只读旁路 AI 问答与中文快照降级；`resume` 成功后自动唤醒活跃轮次推进）
- `apps/api/src/services/operating-hub-runner.ts`（修正 `step_approval` 卡点提示语）
- `packages/governance/src/intervention-service.ts`（中文状态映射、消除英文 `'active'` 外露，保留零副作用事务保证）
- `apps/web/src/design-system/system.css`（排除表单内层元素的 `:focus-visible` 外框冲突）
- `apps/web/src/components/AppSelect.tsx`、`apps/web/src/styles/ui.css`（新增紧凑自适应宽度模式与顶栏/避让样式）
- `apps/web/src/pages/app/operating-hub/GovernanceRulesPanel.tsx`（去技术化文案与窄屏换行修复）
- `apps/web/src/pages/app/operating-hub/OperatingWarRoomPage.tsx`（顶栏紧凑单行重排与宠物件层级避让）
- `apps/web/src/pages/app/operating-hub/OperatingTeamHallView.tsx`（内容宽度对齐、流水线防腰斩、修复双图标、补全 A09 独立审查实时工位卡）
- `apps/web/src/pages/app/operating-hub/OperatingKanbanView.tsx`（移除 1220px 硬溢出、响应式五列、区分执行中与观察中图标）
- `apps/web/src/pages/app/operating-hub/OperatingBriefingFeed.tsx`（统一宽度与平台现代卡片风格、移除旧粗彩条与 980px 窄限制）
- `apps/web/src/pages/app/operating-hub/OperatingBacklogDrawer.tsx`（配合 `AppSelect` 紧凑模式优化排布）
- `apps/web/src/pages/app/operating-hub/OperatingNodeDrawer.tsx`（顶部实时思考与输出 + 可展开步骤 + 底部常驻实时纠偏 + 底部安全区）
- `apps/web/src/pages/app/operating-hub/OperatingInterventionDrawer.tsx`（支持 Markdown 展示旁路 AI 回答）

## 4. 验收标准

### 自动化验证
- [x] **双边框与零原生控件守卫**：`AppInput` / `AppTextarea` 在 `.df-ui` 容器内聚焦时无内层直角黑框；`REQ-067` 守卫测试全绿。
- [x] **旁路只读 AI 询问测试**：`inquiry` 调用不改变 `operating_goals.status` 与 `control_revision`，不打断在途节点；模型正常返回时写入自然中文回答；模型失败/未配置时降级为不含 `'active'` 等英文枚举的中文快照。
- [x] **实时活动流解析单测**：验证 `tool/result` 正文与报错详情提取、`assistant/message` 思考块与完整长文本保留（不被 140 字截断）、实时纠偏消息回显、新增常见工具中文名映射。
- [x] **A09 独立审查工位汇总校验**：验证 `buildHqWorkstations` 基于真实 `reviews` 与 `qaStatus` 渲染 A09 工位状态与审查统计，无样本严格返回「暂无样本」，不编造计数。
- [x] **暂停恢复自动续跑回归测试**：复现「节点完成时目标处于 `paused` → 恢复运转（覆盖 `PATCH` 与 `intervene resume` 两条入口）→ 自动推进引擎立即拉起下一就绪节点，且绝不重放已完成步骤」，并校验 `step_approval` 闸门提示语正确。
- [x] **构建与回归测试**：`pnpm build`、`pnpm typecheck`、`pnpm test:unit`、`pnpm --filter @dofwd-company/web test` 与 `req074`/`req075`/`req076`/`req077` 集成测试全绿。

### 人工浏览器复验（实施完成后）
- [ ] 选题池与管理规则页：输入框聚焦仅为柔和外圈圆角光晕，无双边框；横向 `AppSelect` 不挤换行；管理规则页无 `POST 发布` 等开发术语且窄屏不裁切。
- [ ] 作战室详情页与三个 Tab（宽屏 / 1440 / 窄屏）：三 Tab 切换器样式与平台原生规范一致，顶栏紧凑不折三行；三个 Tab（团队大厅 / 任务看板 / 经营日报）均无纵向滚动或高度截断、左右边距与容器宽度一致不跳变；并行轮次流水线步骤卡不被硬切半截；任务看板五列完整可见不截断；经营日报与另外两页风格统一；工位卡「执行中」仅显示 1 个旋转图标；悬浮宠物不遮挡抽屉与底部正文。
- [ ] A09 独立审查实时工位：当步骤进入 A09 审查时，工位网格同步亮出「A09 独立审查」卡片并标明被审步骤，点击可直达对应节点且支持打开 A09 岗位档案；无待审任务时显示待命或本轮真实已审统计。
- [ ] 中途干预「询问」：针对具体进度提问能得到像 `/btw` 一样直接、自然的中文回答，且当前正在执行的节点不受任何影响。
- [ ] 实时插话纠偏：打开运行中节点抽屉能看到 AI 当前思考/阶段输出，可点击展开任意工具步骤查看结果或报错详情，发送纠偏消息后时间线立即回显且后续步骤响应新指令。
- [ ] 暂停与恢复续跑：目标运行中暂停后再点「恢复运转」或「中途干预 → 恢复」，下一批就绪步骤自动接续执行，不再卡死在待执行状态。

## 5. 补充修复记录（A09 审查卡死、工作空间跨节点 403 与日志展示优化）

真实浏览器走查 A09 工位弹窗时暴露出 4 个根因问题，已一并纳入本需求闭环修复：

1. **A09 独立审查提交裁决被 REQ-047 顾问门禁拦截**：在 `apps/api/src/dsh/mcp.ts` 中仅对 `role_a09` 放行 `company_submit_node_qa_review`，同时在 `apps/api/src/dsh/mcp-platform-tools.ts` 中补充显式角色校验（仅 `role_a09` 或总控可调用）；其余写入工具与 A03/T01 限制保持不变。
2. **经营作战室跨节点读取上游工作空间资料报 403**：`operating_hub` 会话通过 `company_save_workspace_item` 保存的产物在创建后立即提升为 `enterprise` 企业共享可见；对历史遗留的 `private` 条目，仅当 `actor.roomKind === 'operating_hub' && item.ownerUserId === actor.userId` 时允许同目标下游节点读取，普通群聊与共享线程的私有隔离规则保持不变。
3. **A09 工位误显示作者会话 & 审查中断无自动升级**：`launchNodeQaReview` 在 `inputContextJson` 记录 `activeQaSessionId`（并兼容回退 `previousDshSessionIds` 中最新 `ophub-qa-*` 会话）；`GET /nodes/:nodeId/live` 返回独立 `qaLiveFeed` 供 A09 工位显示真实审查日志；当 A09 会话已结束（`turnEnded: true`）但仍未提交裁决时，原子升级为 `status: 'awaiting_human'`、`qaStatus: 'escalated'` 并新增 `POST /nodes/:nodeId/retry-qa` 支持一键重发审查。
4. **实时活动流转圈常驻、英文推理置顶与工具名/参数展示优化**：`turn/end` 时收口历史 `turn/start` 为完成态；补齐 `company_*` 中文工具名映射；折叠行不再倾倒纯 UUID JSON；`OperatingStaffModal` 优先呈现中文阶段输出，底层推理草稿默认折叠（仅在实时推理尚无阶段输出时展开）。
