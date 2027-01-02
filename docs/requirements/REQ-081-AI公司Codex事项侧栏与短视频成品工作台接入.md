# REQ-081 · AI 公司 Codex 事项侧栏与短视频成品工作台接入

- **阶段**：M72 极简事项侧栏收口与图文/短视频双成品台统一
- **状态**：已实现（自动化测试与构建全绿，待浏览器复验）
- **依据**：
  - `dofwd-assistant` 参考设计（`对话正文与交付结果.md`、`分镜确认与创作流程.md`、`专业精剪台布局.md`）
  - 承接 `REQ-080`（AI 公司极简三栏工作台与导航收编）与 `REQ-067`（统一表单控件守卫）

## 1. 需求背景

1. **左侧导航主次仍显倒置**：侧栏顶部仍由大黑按钮 `+ 新建对话` 与占满下半屏的 `对话记录` 主导，而真正核心的「AI 公司正在运转的事项」未在侧栏直接列出。
2. **短视频能力尚未接入 `AI 公司` 主工作台**：后端 `apps/video-studio` 与 11 项视频 MCP 工具已齐备，但前端可视化工作台 `VideoProjectStudio` 仅挂在旧的「临时对话」右侧，未接入 `AI 公司` 成品区，导致自主经营无法在同一工作台内闭环承接「图文 + 短视频」双形态内容。

## 2. 核心设计方案

### 2.1 Codex 风格事项侧栏 + 临时对话降权收起

- **顶部主按钮**：由 `+ 新建对话` 替换为 **`+ 下达新事项`**，点击直达 `/app/c/:enterpriseId/operating?newGoal=1` 并打开目标创建向导。
- **顶级入口保持 3 项**：`AI 公司`（唯一聚合待办红点）、`作品与资料`、`公司管理`，底部保留独立 `紧急停派 (⌘.)` 与偏好设置。
- **侧栏主区域改为「进行中事项」**：直接列出当前企业未归档的经营目标（带语义状态色点：`🟠 待拍板/待发`、`🔵 推进中`、`🟢 观察中`、`⚪ 已暂停` 及简短状态词），点击直达对应事项。
- **「临时对话」降权为可折叠次级分组**：默认折叠（当前处于临时对话线程时自动展开），标题行右侧保留轻量 `+` 按钮用于发起单次随手问或拖拽本地附件，不丢任何既有能力。
- 顶部 `OperatingTopBar` 同步精简：桌面端不再重复堆叠多颗目标切换胶囊，仅清晰展示当前事项标题、状态点、预算与花销摘要及常用控制按钮。

### 2.2 短视频工作台接入 `AI 公司` 右侧成品区（对标 `dofwd-assistant` 诚实进度条）

- 在 `OperatingArtifactPane` 右侧成品区新增 **`视频成品`** Tab（与 `图文成品`、`步骤详情`、`调研文档`、`真实数据`、`选题板` 并列，支持右上角「宽屏」展开剪辑）。
- **5 步诚实进度面包屑（纯函数 `computeVideoStageProgress` 驱动）**：
  - `分镜` → `画面 X/N` → `配音` → `剪辑与字幕` → `成片导出`；
  - 严格遵守诚实原则：仅当 `outputWorkspaceItemId` 存在或 `activeRenderJob.status === 'completed'` 时标为「已导出 MP4」，否则明确标示「尚未导出 MP4」，绝不用静态分镜图冒充成片。
- **原地创建与复用**：
  - 自动优先定位当前事项关联（`artifactRefsJson` 或 `campaignId`）的视频项目；多项目时提供 `AppSelect` 切换器；
  - 直接嵌入 `VideoProjectStudio`（分镜板、台词改稿、配音与字幕、时间轴与混音、渲染与下载）；
  - 当尚无视频项目或需要新增时，支持原地展开轻量表单创建竖屏/横屏短视频项目（支持一键带入当前图文稿正文直接拆镜，使用 `AppInput` / `AppTextarea` / `AppSelect` 严格符合 `REQ-067`）。

## 3. 计划改动范围

- `apps/web/src/pages/app/chat/ChatSidebar.tsx`、`AgentChatWorkspace.tsx`、`styles/workspace-chat.css`（Codex 事项侧栏 + 临时对话折叠收起）
- `apps/web/src/pages/app/operating-hub/hq-helpers.ts`、`hq-helpers.test.ts`（`extractVideoProjectIdsFromNodes`、`pickPriorityVideoProject`、`computeVideoStageProgress` 及单测）
- `apps/web/src/pages/app/operating-hub/OperatingTopBar.tsx`、`OperatingArtifactPane.tsx`、`OperatingHqPage.tsx`、`operating-hq.css`（`?newGoal=1` 支持、视频工作台 Tab、5 步诚实进度条与一键拆镜创建）

## 4. 验收标准

### 自动化验证
- [x] `hq-helpers.test.ts` 覆盖：
  - `extractVideoProjectIdsFromNodes` 与 `pickPriorityVideoProject` 按事项/关联推广稿优先级选取视频项目；
  - `computeVideoStageProgress` 严格区分草稿与已导出 MP4，准确计算分镜/画面/配音/剪辑/成片 5 步状态。
- [x] `pnpm -C dofwd-company --filter @dofwd-company/web test`（含 `REQ-067` 静态守卫）全绿（24/24）。
- [x] `pnpm -C dofwd-company --filter @dofwd-company/web build` 与 `pnpm -C dofwd-company typecheck`（10/10 包）全绿。

### 人工浏览器复验
- [ ] 左侧顶部主按钮为 `+ 下达新事项`，点击弹出事项创建向导；侧栏主体直接显示「进行中事项」及状态点；「临时对话」默认折叠且点 `+` 仍可发起临时对话。
- [ ] `AI 公司` 右侧成品区可见 `视频成品` Tab，顶部展示 5 步诚实进度条；支持一键按当前图文稿拆镜创建短视频，并原地打开 `VideoProjectStudio` 宽屏剪辑与渲染预览。
