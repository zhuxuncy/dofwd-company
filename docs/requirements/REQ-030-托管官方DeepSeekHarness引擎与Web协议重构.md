# REQ-030 托管官方 DeepSeek Harness 引擎与 Web 协议重构

- **阶段**：M21 官方 DSH 引擎重构
- **状态**：已验收（Phase 1–4 全部通过；真实 `deepseek-flash` 长文对话可在 `Airumo` 公司直接体验）
- **归属状态域**：`agent-runtime` / `model-gateway` / `dsh` / `chat` / `governance`

## 1. 背景与已确认决策

此前 `dofwd-company` 的 `packages/agent-runtime/src/harness-runner.ts` 仅挂载了 `dsh-system-prompt` 与 `dsh-llm` 做单轮无状态模型调用，未真正启用官方 DeepSeek Harness（`@deepseek-ai/dsh`）的 Agent Loop、多轮持久化会话、`tool_calls`、Subagent 委派、审批追问与中断纠偏能力，导致 AI 员工无法主动查询公司资料、按需读取 Skill 或调用业务工具，且在接入真实推理模型时易因参数透传缺失发生截断。

对照同仓只读参考实现 `dofwd-assistant`（`docker/dsh/`、`apps/api/src/dsh/`、`apps/model-gateway/src/proxy.mjs`、`apps/web/src/dsh-client/`），已于 2026-12-24 确认两项核心架构决策：

1. **Web 端对接方式（1A）**：保留 `dofwd-company` 现有现代三栏 Web 外壳与全部业务模块（产品档案、推广内容、文件与草稿、渠道与数据、公司模型、团队与治理），对话区通过 `apps/web/src/dsh-client/` 直连官方 DSH 容器的 `remote.mux` WebSocket 与原生 RPC 协议。
2. **容器隔离粒度（公司级单容器 + 三重多成员隔离守卫）**：**每家公司 1 个独立非 root Docker 容器与命名持久化数据卷**，使公司的 6 用途模型池、5 位 AI 员工 Preset、公司级 Skills、知识库、MCP 工具与外部连接器只需同步一份 `cordis.patch.yml`，供该公司全体成员（AI + 真人）共享；**首次按需启动后常驻运行，不自动休眠**（后台在短期网关令牌临期前自动无感轮换 `.credentials.yaml`，仅支持管理员/负责人通过 `POST /api/enterprises/:enterpriseId/dsh/stop` 手动停止维护或镜像升级时保卷重建）。针对官方 DSH 本身为单租户进程的特性，平台适配层强制落实以下**三重多成员隔离守卫**：
   - **会话归属隔离（API 反代层）**：每条 `dsh_session_id` 在 `dsh_chat_session_bindings` 登记归属——**AI 1v1 私聊会话**绑定 `owner_user_id`（仅本人与公司负责人可见），**群聊 / 活动室会话**绑定 `room_id`（同公司成员共同实时查看与接力）；API 代理层拦截 `session/list` 并鉴权全部 `session/*` 请求，越权直接返回 `403`。
   - **本轮发起人实时鉴权（薄插件 + `/api/dsh/mcp`）**：容器内零明文 API Key，仅持有公司级短期网关令牌；每次成员发起对话时由 API 写入该会话 `last_actor_user_id`；容器内薄插件调用 `/api/dsh/mcp` 时自动从 DSH 运行时注入不可伪造的 `X-DoFwd-Session-Id`（模型与提示词均不可篡改），后端反查当前真实发起人并实时核验 10 项细粒度权限——权限变更或移除成员立即生效，无需重启公司容器。
   - **磁盘公共区与 S3 私有空间分层**：容器 `/home/dsh/workspace/` 明确作为**本公司公共工作目录**（AI 员工与团队共享的产出、活动草稿、图表与素材）；个人私有文件只存平台对象存储 S3（「文件与草稿 → 我的私有」），**不落公司共享容器磁盘**；仅在私聊且核验操作人为本人时经 `/api/dsh/mcp` 临时按需读取，**群聊一律禁止读取任何人的私有条目**。

> [!IMPORTANT]
> 本重构替代“单轮薄壳调模型”路径，同时完整保留 `dofwd-company` 已验收的多公司隔离、10 项细粒度权限、6 用途公司模型池与双币种账本、产品档案/证据库、推广活动与审校、文件与草稿、5 平台渠道采集等业务能力。

## 2. 架构边界与安全红线

| 层级 | 归属模块 | 职责与安全边界 |
| --- | --- | --- |
| 账号 / 公司门禁与反向代理 | `apps/api/src/dsh/`（`/api/enterprises/:enterpriseId/dsh/*` 与 WebSocket `remote.mux`） | 每次 HTTP 与 WebSocket 请求均实时核验平台登录态与公司成员身份；按 `enterpriseId` 定位该公司专属 DSH 容器；拦截 `session/list` 过滤可见会话并鉴权全部 `session/*` 请求（私聊仅本人与负责人，群聊同公司共享）；发起对话时更新 `last_actor_user_id`；服务端代换并持有容器一次性启动令牌与上游 Cookie，**浏览器永不接触 DSH 启动令牌，容器永不接触平台 Cookie**。 |
| 模型网关代理 | `apps/model-gateway`（`/v1/models`、`/v1/chat/completions`、`/v1/messages`、`/gemini/models/:model:*`） | 仅凭短期公司级 `dofwd_dsh_*` 网关令牌（PostgreSQL `dsh_gateway_tokens` 只存 SHA-256 哈希）鉴权；**容器内零明文 API Key、零密文包络**；实时查库校验公司与所选模型启用态，并按 `X-DoFwd-Session-Id` 关联归属发起人（如存在）记账；按厂商（DeepSeek / OpenAI / Anthropic / Gemini / Qwen / Kimi 等）翻译推理等级（`off` / `low` / `medium` / `high`）并流式透传 `reasoning_content`、`content`、`tool_calls` 与用量；全链路执行流式 API Key 脱敏；统一写入 `model_requests` 分币种账本并执行月预算硬控。 |
| 公司专属容器托管与 5 员工 Preset 同步 | `docker/dsh/`、`apps/api/src/dsh/` | **每家公司 1 个**官方 `@deepseek-ai/dsh --profile web` 非 root 容器（`1000:1000`）；禁用官方直连登录、内置遥测与未经代理的外部检索 Key；动态生成一份公司级 `cordis.patch.yml`，将公司 6 用途启用模型写入 `llm-pi-ai`，将 **5 位标配 AI 员工**（定位 / 内容 / 视觉 / 增长 / 复盘）渲染为 5 个原生 `@deepseek-ai/dsh-agent-preset` 并配置互派 `subagent` 名录；将每位员工启用的官方与自定义 Agent Skills（`SKILL.md` + `references/` + `templates/`）同步写入容器受管目录，交由 `@deepseek-ai/dsh-skill-filesystem` + `@deepseek-ai/dsh-tool-skill` 原生按需读取（不信任脚本保持隔离、绝不执行）；容器 `/home/dsh/workspace/` 作为公司公共工作区。 |
| 公司级 Streamable HTTP MCP 与 Web `dsh-client` | `apps/api/src/dsh/mcp.ts`（`/api/dsh/mcp`）、`apps/web/src/dsh-client/` | 向公司容器暴露受公司隔离、发起人实时鉴权与 10 项细粒度权限守卫保护的业务工具；前端通过 `DshTransport` + `remote.mux` 实时呈现思考流、工具调用与参数、文件交付、审批确认、Subagent 协同状态，支持停止生成（`cancel`）与中途纠偏（`steer`）。 |

### 硬性红线

- **只读目录禁改**：严禁修改 `dofwd-assistant`、`Airumo_V4.2`、`Airumo-V5-20261222`、`Airumo-V5-preview`。
- **依赖隔离边界**：`apps/api`、`apps/worker`、`packages/governance`、`packages/contracts`、`packages/db` 严禁直接 `import @deepseek-ai/*`。
- **不可绕过的人工治理底线**：AI 员工与 MCP 工具**严禁**自动审校通过（Plan A 独立人工审校）、**严禁**自动对外发布、**严禁**自动激活 L4 长期记忆（仅允许提交 `candidate` 候选）。
- **零静默降级**：未启用或被停用的模型、无权限的业务工具、跨公司/他人私聊/他人私有空间请求均须明确返回 `403` / `409`，严禁静默切换计费来源或返回伪造成功文本。
- **私有文件不落共享磁盘**：公司共享容器的 `/home/dsh/workspace/` 仅存放公司公共协作产出；个人私有文件必须留在平台 S3，严禁落入容器共享卷，群聊严禁读取任何人的私有条目。

## 3. 公司级 MCP 工具白名单（`/api/dsh/mcp`）

所有工具调用均由 `Bearer dofwd_dsh_*` 令牌解析 `(enterpriseId, instanceId)`，并读取容器薄插件从 DSH 运行时注入、模型与提示词不可伪造的 `X-DoFwd-Session-Id` 反查 `dsh_chat_session_bindings.last_actor_user_id`；随后实时复核该成员仍属于本公司、账号未停用，并按当前最新 **10 项细粒度权限**鉴权（缺失权限或已移出公司立即返回 `403`，无需重启公司容器）：

### 只读查询工具
- 产品档案与有效证据：读取本公司产品档案、检索有效证据清单与编号（自动排除已撤回证据）。
- 知识库与经验记忆：检索 L3 通用与公司知识库、检索已激活的 L4 经验记忆。
- 推广活动与复盘：列出/查询本公司推广活动、读取推广转化复盘与 5 平台创作者渠道快照（受 `analytics:view` / `channels:view` 权限校验）。
- 成员空间与任务：读取当前发起人有权访问的「文件与草稿」条目（严守默认私有边界：私聊仅在核验为本人时经 MCP 临时读取，**群聊一律禁止读取任何人的私有条目**）、查询本人收件箱与派发任务。

### 受控写操作工具
- 写入成员空间：新建/保存草稿或报告至当前发起人的默认私有空间（S3 存储，绝不自动公开给全公司，亦不落共享容器磁盘）。
- 创建推广草稿：基于产品档案与有效证据创建 `draft` 状态推广活动（受 `campaign:create` 权限校验，绝不自动发布或自审）。
- 多模态生成：调用公司模型池生成配图（`image`）、语音（`audio`）、视频（`video`）并落盘至受管 S3（受 `campaign:create` 权限校验，计入公司分币种账本）。
- 团队协作派发：创建指派给真人同事或 AI 员工的协作任务卡（`todo` 状态，同步团队任务队列）。
- 经验候选沉淀：提交 L4 经验记忆候选（强制 `status = 'candidate'`，须经人工审核后方可激活）。

> [!NOTE]
> 以上 MCP 工具均不提供任何宿主机 shell、平台数据库直连或外部平台直接发布能力；公司容器 `/home/dsh/workspace/` 仅限本公司公共协作产出。

## 4. 数据库变更规划（`0021_dsh_gateway_tokens.sql`）

仅新增两张独立表，幂等建表，不破坏既有表结构与历史数据：

- `dsh_gateway_tokens`
  - `digest`（`text` PK，公司级令牌 SHA-256 哈希，不存明文）
  - `enterprise_id`（`uuid` FK → `enterprises.id` ON DELETE CASCADE）
  - `instance_id`（`text` NOT NULL，对应公司级容器实例）
  - `expires_at`（`timestamptz` NOT NULL）
  - `revoked_at`（`timestamptz` NULL）
  - 索引：`(enterprise_id, instance_id)`
- `dsh_chat_session_bindings`
  - `id`（`uuid` PK）
  - `enterprise_id`（`uuid` FK → `enterprises.id` ON DELETE CASCADE）
  - `room_id`（`uuid` FK → `chat_rooms.id` ON DELETE CASCADE）
  - `room_kind`（`text` NOT NULL，区分 `dm_ai` 私聊与群聊/活动室）
  - `role_key`（`text` NOT NULL，对应 5 位 AI 员工之一）
  - `owner_user_id`（`uuid` NULL FK → `users.id` ON DELETE SET NULL；私聊会话必填，用于归属与 `403` 隔离）
  - `last_actor_user_id`（`uuid` NULL FK → `users.id` ON DELETE SET NULL；每次发起对话时由 API 更新，供 MCP 反查本轮真实操作人并核验实时权限）
  - `dsh_session_id`（`text` NOT NULL，官方 DSH 会话 ID）
  - `created_at` / `updated_at`（`timestamptz` NOT NULL）
  - 唯一约束：`(enterprise_id, dsh_session_id)` 与 `(enterprise_id, room_id, role_key)`

## 5. 四期增量交付计划与验收标准

### Phase 1：迁移 `0021` + `model-gateway` 标准协议代理
- 新增迁移 `0021_dsh_gateway_tokens.sql` 及公司级 `dsh_gateway_tokens` 签发/核验/吊销服务。
- `apps/model-gateway` 新增标准 `/v1/models`、`/v1/chat/completions`、`/v1/messages`、`/gemini/models/:model:*` 代理端点：
  - 校验短期公司级 `dofwd_dsh_*` 令牌（仅存哈希），实时查库核验公司与模型启用态，支持按 `X-DoFwd-Session-Id` 关联真实发起人记账。
  - 按厂商翻译推理等级（`off` / `low` / `medium` / `high`），支持流式 SSE `reasoning_content`、`content`、`tool_calls` 与 `usage` 透传。
  - 实施全链路流式 API Key 脱敏，统一写入 `model_requests` 分币种账本并触发月预算硬控。
- **验收标准**：
  - [x] 迁移 `0021` 连续执行两次幂等无报错。
  - [x] `/v1/models` 仅返回当前公司启用模型，不泄露任何 API Key 或密文。
  - [x] `/v1/chat/completions` 流式与非流式正确透传思考内容、正文、`tool_calls` 与推理参数翻译，并写入 `model_requests` 账本。
  - [x] 跨公司访问、已停用模型、已吊销/过期令牌立即返回 `401` / `403` / `409`；流式响应对上游 Key 完成跨分片脱敏。
  - [x] 新增集成测试 `req030-dsh-gateway-proxy.test.ts` 通过，既有全部测试零回归。

### Phase 2：官方 DSH 镜像、公司级单容器托管与反代
- 在 `dofwd-company/docker/dsh/` 建立官方 DSH 隔离镜像与 `pnpm build:dsh` 构建脚本（非 root `1000:1000`，默认禁用直连登录与遥测）。
- 实现 `apps/api/src/dsh/` 公司级容器生命周期管理器（按 `enterpriseId` 原子创建、就绪探测、**常驻运行不自动休眠**、网关令牌临期自动无感轮换、手动停止保卷与重新启动、镜像升级保卷重建）。
- 实现公司级 `cordis.patch.yml` 动态渲染与 Skill 文件同步：注入公司启用模型（6 用途）、5 位 AI 员工 `@deepseek-ai/dsh-agent-preset`（含互派 `subagent` 名录）及启用的官方/自定义 Skills（`SKILL.md` + `references/` + `templates/`，排除/隔离未信任脚本）；内置薄插件自动注入不可伪造的 `X-DoFwd-Session-Id`。
- 实现 `/api/enterprises/:enterpriseId/dsh/*` HTTP 与 WebSocket `remote.mux` 反向代理（实时鉴权、防令牌/Cookie 泄漏、过滤 `session/list` 与鉴权全部 `session/*`、维护 `last_actor_user_id`、跨公司与越权私聊 `403` 隔离）。
- **验收标准**：
  - [x] `pnpm build:dsh` 成功构建非 root DSH 镜像；容器环境变量与配置均不含明文 API Key。
  - [x] **每家公司 1 个独立容器与数据卷**（不同公司物理容器严格隔离），并发唤醒仅创建一个容器，休眠后唤醒历史会话保留完整。
  - [x] 同公司不同成员各自只能看到自己的 AI 1v1 私聊与公司群聊会话（越权访问他人私聊返回 `403`），公司负责人可按治理边界审计可见会话；群聊会话同公司成员共享观察。
  - [x] 未登录或跨公司访问 `/api/enterprises/:enterpriseId/dsh/*` 与 `remote.mux` 返回 `401` / `403`；浏览器端零 DSH 启动令牌泄漏。
  - [x] 新增集成测试 `req030-dsh-manager-proxy.test.ts` 通过。

### Phase 3：公司级 Streamable HTTP MCP（`/api/dsh/mcp`）
- 实现 `/api/dsh/mcp`（Streamable HTTP MCP），提供第 3 节定义的只读与受控写操作工具。
- 落实本轮发起人实时鉴权：从 `X-DoFwd-Session-Id` 反查 `last_actor_user_id` 并实时校验其 10 项细粒度权限；落实默认私有空间（S3）隔离、群聊禁读私有条目、证据有效态校验与 AI 治理红线（禁止自审/直发/直激 L4）。
- 在公司级 `cordis.patch.yml` 中按 preset 挂载 `/api/dsh/mcp`（携带公司级短期令牌与运行时注入的 `X-DoFwd-Session-Id`）。
- **验收标准**：
  - [x] DSH 容器内可成功完成 MCP 工具发现与只读/受控写操作调用。
  - [x] 同公司无权成员发起调用、成员权限被动态收回后再次调用、跨公司读取、群聊尝试读取他人私有条目、以及自动审校/自动发布/自动激活 L4 等越权行为全部被拒绝（`403`），无需重启公司容器。
  - [x] 私有文件保存仅写入 S3 默认私有空间，不落共享容器 `/home/dsh/workspace/`。
  - [x] 新增集成测试 `req030-dsh-mcp.test.ts` 通过。

### Phase 4：Web 前端 `dsh-client` 接入三栏工作台与真实端到端验收
- 在 `apps/web/src/dsh-client/` 接入官方 DSH 原生 RPC 与 `remote.mux` WebSocket 客户端（参考 `dofwd-assistant` 协议层实现）。
- 5 位 AI 员工的 1v1 私聊切换至原生 DSH 会话（持久化 `dsh_chat_session_bindings`），完整展示思考过程、工具调用与返回结果、Subagent 委派、文件交付、审批追问，并支持停止生成（`cancel`）与中途纠偏（`steer`）。
- 群聊 `@AI员工` 与既有团队协作任务队列平滑协同，多名同公司成员可共同实时观察同一群聊 DSH 会话，并清理已废弃的单轮薄壳直调路径（确认无引用后）。
- **验收标准**：
  - [x] `pnpm build && pnpm typecheck && pnpm test:unit` 全绿，`pnpm test:integration`（含 REQ-030 全部新增套件）零回归。
  - [x] 真实 Docker 公司 DSH 容器（`dofwd-company-dsh:dev`，`1000:1000` 非 root）通过 WebSocket `remote.mux` 与 `session/create` / `session/selectModel` / `session/prompt` 完成端到端闭环（`synthetic_mock` 确定性实测，同公司双成员私聊越权 `session/events` 返回 `403`）；已修复 `tool-subagent` 规范配置（`provider: spawn`、`toolName: subagent`、`maxDepth: 2`、`allowedAgentPresets`）与 `plugin-company` Cordis `inject` 注入，真实 `deepseek-flash` 模型可在公司页面直接对话验证。
  - [x] Playwright 双视口（`1440×900` & `390×844`）截图人工核验通过（0 console/page/403 错误，0 水平溢出），并升级 AI 输出为 Codex / Claude Code / Antigravity 风格无边框内联折叠步骤与细竖线时间轴。

## 6. 失败情形与降级策略

- **本机 Docker 不可用或未构建 DSH 镜像**：`/api/enterprises/:enterpriseId/dsh/status` 与相关对话接口返回明确 `503` 与构建指引（`pnpm build:dsh`），不阻塞产品档案、推广内容、文件与草稿、渠道数据、公司模型、团队治理等其余业务页面。
- **公司尚未启用任何模型**：容器仍可正常启动与查看历史会话，网关 `/v1/models` 返回空列表并给出前往「公司模型」配置的明确提示。
- **网关令牌过期或被吊销**：网关立即返回 `401` 阻断后续模型与 MCP 调用；重新打开/唤醒工作台时自动轮换新令牌并热更新公司级配置。
- **缺失或伪造的 `X-DoFwd-Session-Id`**：`/api/dsh/mcp` 一律拒绝（`401` / `403`），严禁回退为公司负责人或任意默认成员身份。
- **上游真实推理模型超长思考/限流/网络中断**：网关如实返回结束原因或错误状态，Web 端原样提示真实失败原因与重试入口，严禁以空回执或“已收到请求”掩盖失败。
