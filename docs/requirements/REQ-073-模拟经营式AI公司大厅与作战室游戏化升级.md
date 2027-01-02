# REQ-073：模拟经营式 AI 公司大厅与作战室游戏化升级

- **阶段**：M64 模拟经营式公司大厅与交互升级
- **状态**：待实施（文档已落盘）
- **前置依赖**：[REQ-070](REQ-070-滚动并行排期引擎与经营总览全景监控升级.md)（滚动并行排期与全景监控台）、[REQ-072](REQ-072-A04专业能力包与企业差异策略闭环.md)（A04 专业能力包与企业差异策略）
- **设计启发**：模拟经营游戏交互范式（《游戏发展国》《双点医院》《文明》），结合 `poteto/noodle`（排期依据快照、三档托管、运行中纠偏、待排池）与 `TinyAGI`（在岗状态感、看板与实时交接流）

## 1. 需求定位与核心原则

### 1.1 目标

在完整复用现有 SSE 实时流、多轮滚动 DAG 引擎、A09 独立质检、DoFwd Pet（瓦力机械工）以及能力包/企业习惯数据的前提下，将「经营总览作战室」升级为 **精致现代 2.5D 矢量微缩办公室** 风格的模拟经营体验，让非技术老板：

- 扫一眼就知道公司里谁在忙、哪一步卡住了、活正在传给谁；
- 3 秒内用事件卡完成拍板、批注或半路插话纠偏；
- 在游戏化沉浸感与专业工作台效率之间一键自由切换（**公司大厅 / 无限画布 / 任务看板 / 经营日报** 共用同一份真实数据）。

### 1.2 诚实与工程约束

- **100% 真实数据驱动**：战报胶囊、员工战绩、一次通过率、Token 消耗、倒计时均来自真实数据库与运行态，**严禁编造虚假 KPI、经验值或单价**。
- **不破坏既有能力与治理红线**：A01–A09 九岗权责、A09 独立质检、正式对外发布审批、预算上限与停派机制不变；不触碰已冻结的旧版 REQ-047 代码。
- **严格遵守 REQ-067 规范**：前端全部表单控件使用 `apps/web/src/components/form/` 自研组件（零原生 `<select>` / `type="checkbox"` / `type="date"` / `type="datetime-local"`），旋转动画统一使用 `.app-spin-icon` / `app-spin`。

## 2. 视觉风格与 4 视图架构

### 2.1 视觉风格

- **精致现代 2.5D 等轴测矢量微缩办公室**（纯 SVG + 物理弹簧微动效，自适应 Clean Light 浅色与深色主题，高清锐利、零 WebGL 卡顿，与现有工作台及瓦力机械工风格统一）。
- **4 大功能工区布局**：
  - **情报调研区**（左上）：`A02 战略研究`、`A07 产品定位`
  - **创意制作室**（中上）：`A04 创意内容`、`A06 商务转化`
  - **质检与增长台**（右上）：`A09 独立审查`、`A05 增长渠道`、`A03 经营核算`、`A08 客户成功`
  - **总裁指挥台**（下方居中）：`A01 总经理` + **总控瓦力**（随任务派发/交接在走廊间平滑移动）

### 2.2 作战室顶栏 4 视图一键切换

同一套 SSE 实时数据驱动，零切换成本：

| 视图标识 | 名称 | 核心用途 |
| --- | --- | --- |
| `office` | **公司大厅** | 2.5D 微缩办公室游戏视角，直观掌控全局工位、气泡、交接飞行动效与 `!` 待办 |
| `canvas` | **无限画布** | 既有竖向多泳道 DAG 因果图，查看多轮滚动依赖与并行链路 |
| `kanban` | **任务看板** | 6 列状态板（`待排期` → `执行中` → `A09 质检` → `待我拍板` → `观察窗` → `已完成`），1 分钟清完待办 |
| `briefings` | **经营日报** | 既有公司简报、质检摘要与观察窗脉冲记录流 |

## 3. 六大核心功能模块

### 3.1 活体公司大厅与工位 5 态 + 交接飞行动效（`OperatingOfficeHall.tsx`）

- **工位 5 种活体状态**：
  1. **空闲待命**：静置微缩工位；
  2. **干活中**：工位呼吸光圈 + 头顶实时台词气泡（如「正在按小红书能力包生成第 3 张卡片…」）+ 计时；
  3. **观察窗巡检**：淡蓝雷达波纹 + 「7 天观察中 · 第 X 天」；
  4. **等你拍板 / 需仲裁**：工位头顶跳动黄色 **`!`**，点击直接原地弹出决策事件卡；
  5. **异常 / 失败**：红色警示角标，点击直接打开对应节点抽屉查看原因与重试。
- **交接飞行动效**：上游节点完成并触发下游节点时，一枚发光「产物胶囊」沿工区连线飞向下游工位，并在目标工位飘出轻量 `+1 完成 ✓` 反馈。
- **默认与点击交互**：点击空闲或工作中的工位弹出「员工角色养成卡」；点击带 `!` 或节点气泡的工位弹出「总裁决策事件卡」或对应节点详情抽屉。

### 3.2 顶部模拟经营控制条（Game HUD）

整合进 `OperatingWarRoomPage.tsx` 顶栏，一行看全、一键操控：

- **左侧（战报胶囊）**：目标进度（如 `6/7 步`）、已发布笔记数、累计 Token 与预算花费（未定价模型仍如实提示未配置单价）；数据更新时轻量跳动反馈。
- **中间（三档托管直切 + 启停）**：
  - 将 `controlMode` 扩展为三档一键切换：`async_auto`（全托管）/ `checkpoint`（关键卡点）/ `step_approval`（逐节点确认）；
  - 目标级 **暂停 / 继续** 快捷按钮。
- **右侧（公司节拍器倒计时）**：
  - 实时展示「距自动开启下一批还剩 X 天 Y 小时」及「距下次后台巡检约 N 分钟」；
  - 保留 **立即巡检** 与 **提前开启下一批** 快捷动作。

### 3.3 总裁决策事件卡 + 本轮排期依据快照 + 半路插话纠偏

- **总裁决策事件卡（`OperatingDecisionEventDock.tsx`）**：
  - 当存在待老板拍板的节点（选题确认、A09 连续打回需仲裁、发布确认）或待确认的能力包习惯提案时，以简洁事件卡浮层/停靠栏呈现；
  - 卡片展示背景摘要、A09 意见/评分（如有）、关联成品预览入口，以及 **批准放行 / 写批注打回 / 看成品** 快捷动作，3 秒内完成决策。
- **本轮决策依据快照（`decision_snapshot_json`）**：
  - 总控开新一轮（含滚动并行批）时，自动将当时参考的 **最新渠道数据摘要、历史轮次避重选题、采纳的待排选题池条目、老板原则与批注、剩余预算** 落盘至 `operating_cycles.decision_snapshot_json`；
  - 作战室顶部以可折叠卡片白盒展示「本轮为什么这么排」，彻底消除黑盒疑惑。
- **运行中半路插话纠偏（`POST .../nodes/:nodeId/steer`）**：
  - 对处于 `running` 状态且绑定了活跃 DSH Session 的节点，抽屉内提供「半路插话」输入框；
  - 后端将老板纠偏指令实时注入该运行会话并记录审计批注，无需干等整步跑完或强行中止重来。

### 3.4 员工角色养成卡（`OperatingStaffProfileModal.tsx`）

点击大厅任意工位弹出，全部指标由真实数据库聚合计算：

- **岗位信息与当前状态**：角色名、职责简介、当前正在处理的节点（如有，支持一键打开节点抽屉）；
- **已装备能力包（对接 REQ-072）**：例如 A04 展示 `小红书图文创作包 v1.0.0 · R1`、`公众号长文创作包 v1.0.0 · R0` 与启用技能数（其余岗位展示其有效启用 Skill 数量）；
- **已学会的公司习惯与经验**：企业策略规则条数、已审核激活的 L4 经验记忆数；
- **真实战绩**：累计完成节点数、A09 质检一次通过率（无质检样本时显示「暂无样本」，绝不伪造）、平均单节点耗时。

### 3.5 待排选题池（Backlog，`OperatingBacklogDrawer.tsx`）

- 作战室顶栏快捷按钮「选题池」打开侧边抽屉；
- 支持老板随时录入一句话点子（标题、说明、可选目标渠道、优先级：`high` 置顶 / `normal` 普通 / `low` 低），支持 **置顶 / 划掉 / 删除**；
- 总控下一次滚动排期时，`getOperatingGoalContext` 自动读取 `status = 'open'` 的待排选题（按优先级与创建时间排序）喂给总控；采纳后自动回写 `status = 'scheduled'` 与 `scheduled_cycle_id`（展示「已排入第 N 轮」）。

### 3.6 任务看板视图（`OperatingKanbanBoard.tsx`）

- 6 列布局：`待排期（pending）` → `执行中（running）` → `A09 质检（qaStatus = pending）` → `待我拍板（awaiting_human / needs_revision）` → `观察窗（watching）` → `已完成（completed）`；
- 卡片展示节点标题、负责岗位、当前轮次、耗时与快捷动作（查看 / 拍板 / 重试），方便老板 1 分钟扫清待办。

## 4. 数据模型变更（迁移 `0054_req073_gamified_operating_hq.sql`）

仅做最小增量变更：

1. **新增表 `operating_backlog_items`**：
   - `id uuid primary key default gen_random_uuid()`
   - `enterprise_id uuid not null references enterprises(id) on delete cascade`
   - `goal_id uuid not null references operating_goals(id) on delete cascade`
   - `title text not null`
   - `notes text not null default ''`
   - `channel text`
   - `priority text not null default 'normal'`（`'high' | 'normal' | 'low'`）
   - `status text not null default 'open'`（`'open' | 'scheduled' | 'dismissed'`）
   - `scheduled_cycle_id uuid references operating_cycles(id) on delete set null`
   - `created_by_user_id uuid references users(id) on delete set null`
   - `created_at timestamptz not null default now()`
   - `updated_at timestamptz not null default now()`
   - 索引：`(enterprise_id, goal_id, status, created_at desc)`
2. **扩展表 `operating_cycles`**：
   - `ADD COLUMN IF NOT EXISTS decision_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb;`（保存本轮排期依据快照：渠道数据摘要、避重选题、选题池条目、老板原则与批注、剩余预算、生成时间）。
3. **契约扩展（`packages/contracts/src/operating-hub.ts`）**：
   - `OPERATING_CONTROL_MODES` 扩展为 `['checkpoint', 'async_auto', 'step_approval'] as const`（同步确认 `operating_goals.control_mode` 无阻碍 CHECK 约束；若存在则一并扩展）；
   - 新增 `OperatingBacklogItem`、`OperatingCycleDecisionSnapshot`、`OperatingStaffWorkforceProfile` 及对应 Zod 校验 Schema。

## 5. 后端接口设计（`apps/api/src/routes/operating-hub.ts`）

- `GET /api/enterprises/:enterpriseId/operating-hub/workforce-profiles?goalId=`：聚合返回 9 岗 + T01 的真实战绩、当前在跑节点、已装备能力包（对接 `listEnterpriseCapabilities`）、企业习惯数与已审核 L4 记忆数。
- `GET /api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog`：查询目标下的待排选题池（含 `open` / `scheduled` / `dismissed`）。
- `POST /api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog`：新增选题池条目。
- `PATCH /api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog/:itemId`：置顶/改优先级/改状态（`open` / `dismissed`）。
- `DELETE /api/enterprises/:enterpriseId/operating-hub/goals/:goalId/backlog/:itemId`：删除选题池条目。
- `POST /api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/steer`：对运行中（`running`）且绑定活跃 DSH Session 的节点注入半路纠偏指令，同步记入 `operating_annotations` 并触发 SSE 刷新。
- **排期链路增强**：`getOperatingGoalContext` 与 `company_propose_cycle_plan` 接入 `open` 选题池条目，创建/修订轮次时自动写入 `decision_snapshot_json`，并支持把被采纳的 `backlogItemIds` 标记为 `scheduled`。

## 6. 前端文件拆分

全部位于 `apps/web/src/pages/app/operating-hub/`：

- `OperatingOfficeHall.tsx`（2.5D 等轴测矢量微缩大厅、工位 5 态、实时气泡、产物胶囊飞行动效、瓦力走廊走动）
- `OperatingKanbanBoard.tsx`（6 列任务看板）
- `OperatingDecisionEventDock.tsx`（总裁决策事件卡）
- `OperatingStaffProfileModal.tsx`（员工角色养成卡弹窗）
- `OperatingBacklogDrawer.tsx`（待排选题池侧边抽屉）
- `OperatingWarRoomPage.tsx`（升级顶部 Game HUD、4 视图切换、可折叠「本轮决策依据快照」、整合新组件）
- `OperatingNodeDrawer.tsx`（运行中节点增加「半路插话纠偏」输入区）

## 7. 实施顺序与必验验收标准

### 实施顺序

1. 需求文档落盘（已完成）；
2. 契约扩展 + 数据库迁移 `0054_req073_gamified_operating_hq.sql`；
3. Governance 聚合逻辑（`backlog`、`decisionSnapshotJson`、`workforce-profiles`、`step_approval` 推进策略）+ API 路由（含 `steer` 半路纠偏）；
4. 前端 2.5D 公司大厅 + 看板 + HUD + 事件卡 + 养成卡 + 选题池；
5. 单测、Web 静态守卫、API 集成测试与全量构建校验。

### 必验验收标准

1. **4 视图实时同步**：`office` / `canvas` / `kanban` / `briefings` 切换零报错、共用同一份 SSE 实时状态，待办数量与节点状态完全一致。
2. **三档托管生效**：`async_auto` / `checkpoint` / `step_approval` 可从作战室顶栏直接切换并持久化；`step_approval` 下非自动节点按要求进入 `awaiting_human` 等待老板确认。
3. **排期白盒快照与选题池闭环**：新增置顶选题后发起新一轮排期，总控上下文可见该条目；`decision_snapshot_json` 准确记录依据并在作战室顶部可读展示；被采纳条目自动变为 `scheduled` 并关联目标轮次。
4. **半路插话纠偏**：对 `running` 节点调用 `POST .../nodes/:nodeId/steer` 能写入批注记录并向对应 DSH 会话发送纠偏指令；对非 `running` 节点拒绝并返回明确错误。
5. **真实员工战绩 & 跨企业隔离**：`workforce-profiles` 数据全部源自真实表聚合（无质检样本时显示空态/null，绝不造假）；A04 正确展示 REQ-072 能力包装备与修订号；企业甲无法读取或修改企业乙的选题池与员工战绩。
6. **REQ-067 守卫与视觉规范**：`pnpm --filter @dofwd-company/web test` 全绿（零原生表单控件、零失效 `spin` 动画），浅色 Clean Light 与深色主题下 2.5D 大厅文字清晰无遮挡。
