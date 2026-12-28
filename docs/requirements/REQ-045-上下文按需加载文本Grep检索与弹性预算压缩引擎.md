# REQ-045 上下文按需加载、文本 Grep 检索与弹性预算压缩引擎

- **阶段**：M36 上下文治理与按需检索
- **状态**：已验收
- **涉及范围**：`docs/`、`packages/governance`、`apps/api`
- **硬性约束**：纯后端静默架构优化，**零前端 UI 改动**（`apps/web/*` 保持不动）；AI 员工严格维持 **4 岗**，侧栏工具箱维持 **5 项**；严禁修改 `dofwd-assistant` / `Airumo_*`。

## 1. 需求背景与目标

随着 `role_content` 合并视觉与视频技能达到 13 个、企业知识库与工作空间文档持续增长，原有全量拼装与硬截断（`.slice(0, 1200)` / `.slice(0, 600)`）方式出现以下瓶颈：
1. **每轮提示词冗余膨胀**：不相关技能的完整指令被重复注入模型上下文，浪费 token 并稀释关键规则注意力。
2. **盲目截断破坏结构**：中段截断会直接切掉 Markdown 标题大纲、关键对比表与末尾合规守门/待补证清单。
3. **缺少跨资产检索与分页深读**：DSH Agent 缺少跨 L2 证据 / L3 知识 / L4 记忆 / 工作空间的统一文本/正则 Grep 工具与大文档分页读取接口，也缺少单轮检索死循环熔断保护。

本需求以**零新增外部依赖、零向量库依赖、零前端 UI 噪音**的原则，引入渐进式披露（Progressive Disclosure）上下文引擎。

## 2. 核心架构设计

### 2.1 常驻薄核（Always-On Thin Core ≤ 2500 字符）
- `buildRolePersona` 常驻上下文严格瘦身以提升提示词缓存命中率：
  - L1 产品档案摘要上限 `<= 1200` 字符（通过 `summarizeStructuredText` 保留结构压缩）。
  - L4 Core 记忆上限 `<= 800` 字符（最多 `8` 条）。
  - 近期章节（Episodes）仅保留 `3` 条标题。
- 工具指引显式引导 Agent 优先使用 `company_grep_assets` 检索与 `company_read_workspace_item(itemId, offsetChars, maxChars)` 分页深读。

### 2.2 按需技能路由（On-Demand Skill Routing）
- 新增纯函数 `selectOnDemandSkills`，结合：
  - `roleKey × channel × mediaMode × contentFormat` 亲和标签权重；
  - 查询语句中的显式技能提及与语义意图词；
  - `scoreTextRelevance(query, name + description)` 轻量相关性得分；
  - `pinnedSkillKeys`（显式置顶的合规或用户点名技能）。
- 全量注入技能数受 `maxFullSkills`（默认 `3`）约束（置顶技能全保留）；其余已启用技能降级为单行目录索引（`skillKey` + `name` + `<= 90` 字符精简说明），显著降低 `role_content`（13 个技能）的每轮上下文开销。

### 2.3 跨资产文本 / 正则 Grep 与中文 2-gram 兜底
- `extractCjkSearchTerms(query)`：提取 ASCII 词元与中文 2-gram（零 LLM/embedding 依赖）。
- `scoreTextRelevance(query, text)`：优先精确子串匹配，其次词元与中文 2-gram 覆盖度评分，归一化至 `[0, 1]`。
- `grepTextBlocks(blocks, opts)`：
  - 默认执行快速大小写不敏感字面量匹配（`matchMode: 'exact'`）；
  - 当字面量匹配结果为 0 且非正则模式时，自动降级为中文 2-gram 模糊匹配（`matchMode: 'fuzzy_2gram'`）；
  - 当 `regex: true` 时强制执行 **ReDoS 防护**：限制正则长度 `<= 120` 字符，并拒绝嵌套量词（如 `(.+)+`、`(a*)*`）等危险模式（抛出 `DomainError('VALIDATION_ERROR', ...)`）。

### 2.4 确定性结构保留摘要与弹性预算分配器
- `summarizeStructuredText(text, maxChars = 2600)`（思路参考 `dofwd-assistant` `context-budget.ts`）：
  - 原文长度 `<= maxChars` 时原样返回（`truncated: false`）；
  - 超长时按行边界确定性保留：Markdown 标题大纲（`#`–`###`，最高 25%）、开头结论（剩余 55%）、关键表格行与含指标/证据编号的要点（剩余 20%）、末尾待补缺口/合规守门/清单段（剩余预算），并将未用余量顺延回填给正文与尾段，避免粗暴截断。
- `readTextSlice(text, offsetChars = 0, maxChars = 8000, hardMaxChars = 16000)`：安全边界钳制的文本切片器，支持大文档按页读取。
- `allocateContextBudget(sections, totalBudgetChars = 12000)`：按权重比例分配预算，经多轮（2–4 轮）迭代将短/空分区的未用余量自动重分配给超长分区，并尊重单分区 `maxChars` 上限；仍超额的分区统一交给 `summarizeStructuredText` 压缩。

### 2.5 DSH MCP 按需检索扩展与隐私熔断
- 新增 MCP 工具 **`company_grep_assets`**：支持 `query`、`regex`、`scopes`（`evidence` / `knowledge` / `memories` / `workspace`，默认全 4 域）、`maxMatches`（1–20，默认 8）。
  - **租户与隐私硬隔离**：严格限定 `actor.enterpriseId`；在群聊会话（`actor.isGroupSession === true`）中，`workspace` 域强制仅检索 `visibility === 'enterprise'`，绝不泄露成员私有或共享项。
- 扩展 **`company_read_workspace_item`**：新增可选 `offsetChars` / `maxChars`（默认 `8000`，硬上限 `16000`），保持 `item.content` 向后兼容并返回顶层 `pagination`。
- **单会话读工具熔断器**：按 `${actor.enterpriseId}:${actor.dshSessionId}` 统计 2 分钟滚动窗口内读/检索工具调用次数，上限 `24` 次，超限拒绝并引导 Agent 基于已有上下文收敛输出。
- 升级 `catalogVersion: '4'`，确保运行中的 DSH 容器自动刷新工具清单。

## 3. 验收标准

- [x] `docs/requirements/README.md` 已登记 `REQ-045`
- [x] `packages/governance/src/context-budget.ts` 实现并导出 `summarizeStructuredText`、`readTextSlice`、`extractCjkSearchTerms`、`scoreTextRelevance`、`grepTextBlocks`、`selectOnDemandSkills`、`allocateContextBudget`，无新增外部依赖
- [x] `summarizeStructuredText` 在超长文档压缩时保留标题大纲、开头结论、Markdown 表格/事实要点及末尾守门清单，且不超预算
- [x] `grepTextBlocks` 支持字面量精确匹配、中文 2-gram 兜底与安全正则，并拒绝超长及嵌套量词 ReDoS 正则（`VALIDATION_ERROR`）
- [x] `selectOnDemandSkills` 对 `role_content` 13 个技能的小红书图文卡片查询收敛为 Top 3 全量 + 10 条精简索引（描述 `<= 90` 字符），且置顶技能绝不丢失
- [x] `allocateContextBudget` 支持迭代余量重分配与单分区上限钳制
- [x] `chat-orchestrator.ts`、`campaign-relay.ts`、`marketing-runner.ts` 完成按需技能路由与弹性预算接入，兼容全部既有返回结构与 SSE 事件
- [x] `company_grep_assets`、`company_read_workspace_item` 分页、24 次熔断器与薄核 Persona 生效（`catalogVersion: '4'`）
- [x] 隐私隔离通过实时 Postgres 验证：私有工作空间条目仅在本人私聊可被 `company_grep_assets` 命中，群聊/其他成员/其他企业均不可见
- [x] 零前端 UI 改动（`apps/web/*` 未修改），未修改 `dofwd-assistant` / `Airumo_*`
- [x] `pnpm build && pnpm typecheck` 全量 10 包 0 错误，治理单测、Web 单测、渲染/工具单测与 `req045-context-ondemand.test.ts` 全部通过

## 4. 验收记录

- **范围与边界审计**：仅修改 11 个后端与文档文件，零 `apps/web/*` 前端改动，零 `dofwd-assistant` / `Airumo_*` 改动，零新增外部依赖。
- **构建与类型检查**：`pnpm build && pnpm typecheck`（10/10 工作区包，0 错误）。
- **单元测试**：
  - `@dofwd-company/governance`：**96/96** 通过（含 `context-budget.test.ts` 8 项测试，覆盖结构保留摘要、分页边界钳制、中文 2-gram 兜底、ReDoS 拦截、13 技能收敛为 Top 3 全量 + 10 索引、比例余量重分配回归验证）。
  - `@dofwd-company/web`：**5/5** 通过。
  - API 视觉渲染与工具单测（`visual-card-renderer.test.js`、`safe-image-fetch.test.js`、`zip-pack.test.js`）：**11/11** 通过。
- **实时 Postgres 集成与回归测试**：`req045-context-ondemand.test.js` 及 `req021` / `req023` / `req028` / `req030` / `req036` / `req042` / `req043` / `req044` 回归矩阵共 **11/11** 通过。
- **验收期间发现并修复的问题**：
  1. `allocateContextBudget` 原末项余量吸收逻辑会将释放的余量全量倾倒给最后一项：已改为严格按权重多轮比例分配，仅在无余量可释放后将极小整除尾差按降序权重逐字符补齐，并补充单行纯文本 `summarizeStructuredText` 预算利用率修正与回归用例。
  2. `allocateRoleContextSections` 原先未将已加载的 `skill_package_assets` 与 `hard_guardrails` 开销计入 `maxSystemChars`，导致 `req023-knowledge-memory.test.js` 中 L3/L4 上下文及 `executionTrace` 被提前截断：已显式传入 `skillAssetsChars` / `hardGuardrailsChars` 并预留固定系统开销（安全上限兜底 `24_000`）。
