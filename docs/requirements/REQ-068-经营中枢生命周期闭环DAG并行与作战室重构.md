# REQ-068：经营中枢生命周期闭环、DAG 并行与作战室重构

- **状态**：已实现（待浏览器实测验收）
- **所属阶段**：M59 经营中枢生命周期闭环与作战室重构
- **前置需求**：[REQ-065](REQ-065-白盒自主经营中枢与真人批注纠偏闭环.md)、[REQ-066](REQ-066-经营中枢作战室与自动连续推进重构.md)、[REQ-067](REQ-067-全站自研基础表单组件库与零原生控件规范.md)

## 1. 背景与问题

实机使用经营总览与目标详情页（作战室）后暴露出三类问题：

1. **生命周期不完整**：目标支持暂停、完成、归档，但归档后既无恢复入口也无法彻底删除；异常卡住的执行中节点缺少安全中止/重置接口。
2. **DAG 并行能力未释放**：底层数据结构本身支持动态 DAG 有向无环图与并行分支，但自动推进器每次只派发 1 个节点，前端流程栏也仅画了一根单列竖线，容易误解为死板的串行步骤。
3. **作战室布局与交互混乱**：
   - 主从网格采用 `repeat(auto-fit, minmax(min(320px, 100%), 1fr))` 且缺少 `min-width: 0`，长报告表格/链接会将右侧详情栏与顶栏操作区横向撑爆出屏幕；
   - 顶栏缺少目标状态徽章，已归档/已完成状态缺少明确横幅与恢复/删除按钮；
   - 右栏将产出、拍板、轨迹、批注全部竖向平铺堆叠，阅读与纠偏体验割裂。

## 2. 改动范围

### 2.1 后端生命周期闭环与安全约束
- **`DELETE /api/enterprises/:enterpriseId/operating-hub/goals/:goalId`**（`admin` 权限，经 `operating-hub-service.ts#deleteOperatingGoal`）：
  - 进行中（`active`）目标拒绝删除（返回 `409 CONFLICT`，提示先暂停或归档）；
  - 存在 `running` 节点时拒绝删除（返回 `409 CONFLICT`，提示先中止重置）；
  - 同一事务内清理关联的 `dsh_chat_session_bindings`（`room_kind = 'operating_hub'`），删除 `operating_goals`（数据库 `onDelete: 'cascade'` 级联删除轮次、节点、批注、修订记录），并写入 `audit_logs`（`operating_hub.goal.delete`）。
- **`POST /api/enterprises/:enterpriseId/operating-hub/nodes/:nodeId/reset`**（`admin` 权限，经 `operating-hub-service.ts#resetOperatingNode`）：
  - 仅允许对 `running` / `failed` / `needs_revision` / `awaiting_human` 节点执行重置（已完成/已跳过返回 `409 CONFLICT`）；
  - 状态回退为 `pending`、清空 `dshSessionId`，记录 `lastResetAt` / `lastResetReason` 并写入 `audit_logs`（`operating_hub.node.reset`）。

### 2.2 DAG 并行自动推进
- 升级 `apps/api/src/services/operating-hub-runner.ts#advanceOperatingCycleAutoPilot`：
  - 新增 `MAX_PARALLEL_NODES_PER_CYCLE = 3` 并发上限；
  - 同一轮次内依赖已全部完成的多个 `pending` / `needs_revision` 自动节点按空余槽位并行派发；
  - 仍保留人工卡点（`publish_gate` 及无 `strategy` 节点时 checkpoint 模式的 `content_creation`）与 `nodeId` 返回字段的向后兼容。

### 2.3 DAG 分层可视化与作战室主从分区重构
- 新增纯函数工具 `apps/web/src/pages/app/operating-hub/dag-layout.ts` 及单测 `dag-layout.test.ts`，将任意 DAG 按拓扑层级分组，识别并行分支与汇聚节点。
- 经营总览 `OperatingHubPage.tsx`：卡片改为非嵌套 `<button>` 结构，为已归档/已暂停/已完成目标提供「恢复运转」「彻底删除（二次确认）」「进入作战室」快捷操作。
- 流程主线 `OperatingPipelineRail.tsx`：按阶段分层渲染，同层并行分支并排显示，标注「并行 N 项」与「汇聚自 N 个分支」。
- 节点审校工作区 `OperatingNodeInspector.tsx`：保留顶栏动作（执行/重试/中止并重置）与卡点拍板置顶区，下方拆分为 **产出与拍板 / 批注与纠偏 / 执行轨迹** 三个清晰 Tab。
- 作战室主框架 `OperatingWarRoomPage.tsx`：使用 `.ophub-warroom-split`（左窄 `clamp(300px, 28vw, 370px)` 固定吸顶 + 右宽 `minmax(0, 1fr)` 独立防撑爆），补齐 `archived` / `completed` / 并行 `running` 状态横幅与全状态顶栏徽章，并接入并行节点轮询。
- 设置抽屉 `OperatingGoalSettingsDrawer.tsx`：补齐已归档/已完成恢复入口与非进行中目标彻底删除入口。

## 3. 验收标准

- [x] `active` 或含 `running` 节点的目标调用 `DELETE /goals/:goalId` 返回 `409`；归档后删除返回 `200`，关联记录与隐藏会话绑定全部清理且写入审计日志，再 `GET` 返回 `404`。
- [x] `POST /nodes/:nodeId/reset` 可将 `running` 节点重置回 `pending` 并清空 `dshSessionId`，已完成节点返回 `409`。
- [x] 菱形 DAG（`n1 → [n2a, n2b] → n3`）在 `n1` 完成后自动并行启动 `n2a` 与 `n2b`，未双双完成前 `n3` 保持 `pending`。
- [x] 前端 `dag-layout.test.ts` 与 `form-controls.test.ts`（零原生控件静态守卫）全部通过。
- [x] 全仓 `build`、`typecheck`、`test:unit` 及 API 集成测试（`req068` / `req066` / `req065-phase1/2/3`）全部通过。
- [ ] 浏览器实测复验（宽屏/窄屏/深浅色下无横向撑爆、并行分支并排展示、Tab 分区清爽、归档恢复与彻底删除流程顺畅）。
