# REQ-028 · 三栏 Agent Chat 协作工作台与实时流重构

- **阶段**：M19 AgentChat协作工作台
- **状态**：已验收
- **迁移**：`packages/db/migrations/0020_agent_chat_workspace.sql`
- **关联设计**：[公司级模型池与三栏 Agent Chat 协作工作台重构设计](../design/公司级模型池与三栏AgentChat协作工作台重构设计.md)

## 1. 背景与目标

将公司工作台默认主界面重构为 **现代极简三栏 Agent Chat 协作工作台**（原创 Linear / Slack / 飞书高定协作质感，不参考 Airumo 视觉），把真人同事与 5 位 AI 员工作为平等的独立 Agent 放入同一个实时对话协作空间：

1. **三栏布局**：左侧（公司切换器 + 置顶「我的任务」双向队列入口 + 频道/战役群 + 5 位 AI 员工 1v1 + 真人同事 1v1 + 按 10 项权限裁剪的底部工具箱）、中间（SSE 实时对话流 + 角色化欢迎与一键开工条 + 7 类内嵌互动卡片 + `@` / `/` 输入框，可切换至「我的任务」面板）、右侧（可折叠上下文工作区）。
2. **开箱即用 3 个默认频道**：新建公司（及老公司首次进入时幂等初始化）自动创建 `# 营销总控台`（默认落地）、`# 选题与内容工坊`、`# 渠道数据与复盘`，解决「新成员进来不知道平台能干什么」的问题。
3. **群聊显式 `@召唤` + `/` 快捷指令**：1对1 AI 私聊每条消息直接响应；群聊/频道内只有显式 `@某位AI` 或使用 `/` 指令时才触发 AI（真人自由讨论绝不误触发、省 Token）。
4. **成员双向任务队列（飞书 / 钉钉 / Linear 融合）**：每位成员拥有统一任务队列，同时聚合通用协作任务与推广活动指派，涵盖「指派给我的」「待我审校的」「我指派出的（含真人与 AI 员工）」「待重派告警」四视角，并与聊天流内任务指派卡双向联动。
5. **SSE 实时同步**：复用现有 Redis Pub/Sub 秒级推送新消息、AI 思考态、卡片状态变更、未读计数、`@我` 红点与任务队列变更。
6. **底层能力无损收口**：已验收的 4 层知识库、成员私有工作空间、5 平台渠道采集、方案 A 防自审、分币种成本账本与 DeepSeek Harness 技能包全部保留，原路由零死链。

## 2. 数据库与契约变更

- **迁移 `0020_agent_chat_workspace.sql`（幂等）**：
  - `chat_rooms`：`id`、`enterprise_id`、`kind`（`channel | campaign_room | dm_ai | dm_human`）、`slug`、`title`、`description`、`icon`、`campaign_id`（可空）、`dm_ai_role_key`（可空）、`dm_pair_key`（唯一防重复建 1v1 房间）、`is_default`、`created_by_user_id`、`last_message_at`、`created_at`。
  - `chat_room_members`：`room_id`、`user_id`、`last_read_at`、`mention_unread_count`。
  - `chat_messages`：`id`、`enterprise_id`、`room_id`、`sender_type`（`human | ai_role | system`）、`sender_user_id`、`sender_role_key`、`content`、`mentions_json`、`card_type`（`null | ideas | campaign_draft | image_gallery | review_request | channel_snapshot | workspace_item | task_assignment`）、`card_payload_json`、`linked_campaign_id`、`reply_to_message_id`、`created_at`。
  - `member_tasks`：`id`、`enterprise_id`、`title`、`description`、`status`（`todo | in_progress | done | cancelled`）、`priority`（`normal | high | urgent`）、`assignee_type`（`human | ai_role`）、`assignee_user_id`、`assignee_role_key`、`assigner_user_id`、`source_room_id`、`source_message_id`、`linked_campaign_id`、`result_summary`、`due_at`、`completed_at`、`created_at`、`updated_at`。
- **契约（`packages/contracts/src/agent-chat.ts`）**：
  - 定义房间、消息、双向任务、7 类结构化互动卡片载荷、SSE 事件帧（`ready` / `message.created` / `ai.thinking` / `card.updated` / `unread.updated` / `task.updated`）及斜杠指令目录（`/ideas` `/draft` `/pipeline` `/image` `/review` `/analytics` `/save` `/task`）。

## 3. 后端服务与 API 契约

- **治理服务 `packages/governance/src/chat-service.ts`**：
  - `ensureDefaultCompanyRooms`（幂等初始化 3 个默认频道）
  - `listCompanyRoomsForUser`（批量返回频道、AI 私聊、真人私聊及未读/`@我` 红点，无 N+1）
  - `openOrCreateDmRoom` / `createCampaignRoom` / `listRoomMessages` / `markRoomRead`
  - `postHumanMessage`（解析 `@mentions` 并更新未读与 `@我` 计数） / `postAiRoleMessage`
  - `createMemberTask` / `updateMemberTask` / `listMemberTaskQueue`（统一聚合通用任务与推广活动指派，返回 `assignedToMe`、`reviewByMe`、`assignedByMe`、`needsReassign` 与计数）
- **推广活动筛选增强**：`GET /api/enterprises/:enterpriseId/campaigns?scope=assigned_by_me` 支持筛选「我发起并指派出去的」推广活动。
- **实时与编排服务（`apps/api`）**：
  - `chat-events.ts`：基于 Redis Pub/Sub（`chat:ent:<enterpriseId>`）的 SSE 广播。
  - `chat-orchestrator.ts`：1v1 AI 私聊、群聊 `@AI` / `/` 指令与 AI 员工任务派单统一走 `packages/agent-runtime`（DeepSeek Harness + 对应角色说明书 + 已启用 Skill + L1–L4 知识记忆 + 公司级默认模型）；卡片内审校操作严格执行方案 A 与双人复核防自审。
- **API 路由（`apps/api/src/routes/chat.ts`）**：
  - `GET /api/enterprises/:enterpriseId/chat/rooms`
  - `POST /api/enterprises/:enterpriseId/chat/rooms`
  - `GET /api/enterprises/:enterpriseId/chat/rooms/:roomId/messages`
  - `POST /api/enterprises/:enterpriseId/chat/rooms/:roomId/messages`
  - `POST /api/enterprises/:enterpriseId/chat/rooms/:roomId/read`
  - `POST /api/enterprises/:enterpriseId/chat/messages/:messageId/card-action`
  - `GET /api/enterprises/:enterpriseId/chat/my-tasks`
  - `POST /api/enterprises/:enterpriseId/chat/tasks`
  - `PATCH /api/enterprises/:enterpriseId/chat/tasks/:taskId`
  - `GET /api/enterprises/:enterpriseId/chat/stream`（SSE）

## 4. 前端重构范围（`apps/web`）

- 新增样式 `apps/web/src/styles/workspace-chat.css`（现代极简协作视觉 + 深色模式适配 + 响应式三栏/抽屉）。
- 新增 `apps/web/src/pages/app/chat/`：
  - `AgentChatWorkspace.tsx`（作为 `/app/c/:enterpriseId/*` 全公司路由的唯一统一壳层，左侧新版 `ChatSidebar` 永久常驻且保持 SSE 连接不中断；切换至产品、推广、成员空间、渠道与数据、公司模型、团队治理等工具箱子页面时不再回退老版 `AppShell` 侧栏，中间区域切换为面包屑顶栏 + 全宽内容区并保留紧急停派/人工接管安全栏与「启用团队」快捷操作）
  - `ChatSidebar.tsx`（置顶「我的任务」红点、频道/战役群、5 位 AI 员工、真人同事未读红点、按 10 项权限裁剪的底部工具箱，并支持当前工具箱子页面激活高亮）
  - `MyTasksPanel.tsx`（4 视角双向任务队列：指派给我的 / 待我审校的 / 我指派出的 / 待重派告警 + 派发任务弹窗 + 内联状态流转）
  - `RoleWelcomeHeader.tsx`（`# 营销总控台` 顶部产品推广卡 + 按当前成员权限动态生成 3～4 个一键开工指令）
  - `ChatMessageCard.tsx`（7 类互动卡片：选题、稿件、配图、方案 A 审校、渠道快报、空间共享、任务指派）
  - `ChatComposer.tsx`（`@` 补全浮层 + `/` 指令面板 + 引用证据/空间条目）
  - `ContextInspectorPane.tsx`（右侧可折叠实时工作区）

## 5. 必验验收清单

- [x] 新建与存量公司进入后均幂等拥有 3 个默认频道，默认落地 `# 营销总控台` 并按当前成员权限展示一键开工卡。
- [x] 群聊普通真人消息绝不误触发 AI；显式 `@AI员工` 或 `/` 快捷指令触发对应 AI 并回复结构化互动卡片。
- [x] 1对1 AI 私聊直接经由 `packages/agent-runtime` + 公司级默认模型执行，且严格计入本公司成本账本。
- [x] 全部 `@deepseek-ai/*` 依赖仍严格隔离在 `packages/agent-runtime` 内（0 越界引用）。
- [x] SSE 实时同步生效：多标签页/多成员之间秒级看到新消息、AI 思考态、卡片状态变更与左侧未读/`@我` 红点。
- [x] 聊天流内「方案 A 审校卡片」严格遵守指定审校人优先、Owner 兜底代审与双人复核防自审（`409 RECUSAL_CONFLICT`）；AI 回复及稿件卡片支持一键「存我的私有」或「归档至该 AI」（均默认 `private`），AI 引用/自动参考文件时展示可点击透明来源芯片直达 `/spaces?itemId=`，右侧「证据与文件」支持 4 视角跨目录引用。
- [x] 每位成员拥有双向任务队列（`指派给我的` / `待我审校的` / `我指派出的[含真人与 AI]` / `待重派告警`），派发给真人或 AI 员工的任务与聊天任务指派卡双向 SSE 实时同步；无权第三方变更他人任务返回 `403`。
- [x] 跨公司访问任何房间、消息、任务或 SSE 流均返回 `403`。
- [x] 迁移 `0020_agent_chat_workspace.sql` 幂等通过；`pnpm build && pnpm typecheck && pnpm test:unit && pnpm test:integration` 全绿（含新增 `req028-agent-chat.test.ts`，历史套件零回归）。
- [x] Playwright 多成员双视口（`1440×900` & `390×844`）全链路验收通过：0 console/page/403/404 错误，0 水平溢出，全部截图人工视觉核验通过。

## 6. 增量增强：实时流式输出、对话附件多模态、Mermaid/LaTeX 与音视频卡片（对齐 DeepSeek Harness & `dofwd-assistant`）

### 6.1 变更范围

1. **实时 Token 与 Thinking 流式输出（SSE）**：
   - `model-gateway` 新增 `POST /internal/infer-stream`，支持 OpenAI 兼容（`reasoning_content`/`reasoning` 及流式 `<think>...</think>` 剥离）、Anthropic（`thinking_delta`/`text_delta`）、Gemini（`thought`/普通分片）与 `synthetic_mock` 分片推送；完成后写入 `model_requests` 计费回执。
   - `packages/agent-runtime` 扩展 `GatewayLlmAdapter` 支持 `gatewayInferStream` 异步队列，严格经由 `@deepseek-ai/dsh-llm` 原生 `StreamChunk`（`block-start` / `reasoning-delta` / `text-delta` / `block-end` / `usage` / `finish`）实时透传。
   - `apps/api` 通过现有 `ChatEventBus`（Redis Pub/Sub SSE）广播 `message.stream.start`、`message.stream.delta`（含 `kind: 'thinking' | 'text'`）与 `message.stream.end`；前端实时渲染流式思考与正文气泡，并在落库后无缝切换为正式消息（零闪烁、零重复）。
2. **对话直接上传/粘贴/拖拽附件与 AI Vision / 文档读取**：
   - 零数据库迁移：附件二进制与 `.meta.json` 存入房间隔离私有 S3（`enterprises/{enterpriseId}/chat/{roomId}/{fileId}-...`），引用元数据保存在 `chat_messages.card_payload_json.attachments`。
   - 新增 `POST /api/enterprises/:enterpriseId/chat/rooms/:roomId/attachments` 与 `GET /api/enterprises/:enterpriseId/chat/rooms/:roomId/attachments/:fileId`，严格执行 `requireEnterpriseMember` + `assertRoomAccess`（跨公司/跨私聊访问返回 `403`）。
   - 前端支持回形针选文件、剪贴板粘贴截图与窗口拖拽上传；消息气泡内嵌图片放大灯箱、音频播放器、视频播放器及文件下载芯片，并支持一键「存到文件与草稿」（`save_attachment_to_workspace`）。
   - AI 触发时自动提取最多 4 张图片（`<= 4MB`）走 `routingPurpose: 'vision'`（未单独指定 Vision 槽位时平滑回退至公司默认 `chat` 模型，绝不覆盖显式停用报错），并读取 `.txt/.md/.csv/.json` 文本内容注入上下文。
3. **Mermaid 图表与 LaTeX 数学公式渲染**：
   - 参考 `dofwd-assistant` 纯 React SVG 方案，零外部重依赖实现 `flowchart`/`graph`（`TD`/`TB`/`LR`）、`sequenceDiagram`、`mindmap`、`erDiagram` 渲染，带源码切换、SVG 下载与全屏放大。
   - 纯 React 无 XSS 实现 LaTeX 公式渲染（块级 `$$...$$` / `\[...\]` 与行内 `$...$` / `\(...\)`，规避 `$199` 价格误判）；流式未闭合 ```` ```mermaid ```` / ```` ```chart ```` / ```` ```kpi ```` / `$$` 代码块展示骨架占位避免闪烁。
4. **音频 / 视频生成与媒体卡片闭环**：
   - `model-gateway` 新增 `POST /internal/generate-audio` 与 `POST /internal/generate-video`，复用 `REQ-027` 公司级 6 用途模型槽位（`audio` / `video`），严格遵守不静默切换与 `model_requests` 账本核算（`audioChars` / `mediaDurationSec`），支持 `synthetic_mock` 可播放 WAV/MP4 与真实厂商接口（OpenAI/MiniMax TTS，DashScope Wan/MiniMax 视频）。
   - 新增斜杠指令 `/生成语音`、`/生成视频` 与卡片类型 `media_asset`，在聊天流内渲染原生可播放 `<audio controls>` / `<video controls>` 卡片，支持下载与一键「存我的私有」（连带文件写入私有空间）。

### 6.2 增量必验标准

- [x] `@deepseek-ai/*` 依赖仍 100% 隔离在 `packages/agent-runtime`。
- [x] SSE 实时流按序推送 `message.stream.start` -> `message.stream.delta` -> `message.stream.end` -> `message.created`，前端思考块与正文逐字流式出现且无重复气泡。
- [x] 对话上传图片/文件后气泡内正常渲染预览；跨私聊或跨公司读取附件返回 `403`；AI Vision 调用收到图片附件并正确响应；一键保存可将附件写入私有「文件与草稿」。
- [x] Mermaid `flowchart` / `sequenceDiagram` 渲染为 `<svg>` 且可切换源码与放大；LaTeX 块级与行内公式渲染正确且 `$199` 等货币保持原文。
- [x] `/生成语音` 与 `/生成视频` 生成 `media_asset` 可播放卡片、写入 `model_requests`（`audio` / `video`）账本，并支持下载与存入私有空间。
- [x] `pnpm build && pnpm typecheck && pnpm test:unit`、全量 `pnpm test:integration` 及 Playwright 双视口（`1440×900` & `390×844`）视觉截图验收通过。
