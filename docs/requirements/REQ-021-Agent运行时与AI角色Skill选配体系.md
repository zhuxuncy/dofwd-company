# REQ-021 Agent 运行时接入（DeepSeek Harness）、AI 角色说明书与 Skill 选配体系

## 1. 背景与目标

基于已评审的设计文档：
- [业务目标、决策流程与人机协同设计](../design/业务目标决策流程与人机协同设计.md)
- [AI 角色、Skill 选配与分层知识记忆体设计](../design/AI角色Skill选配与分层知识记忆体设计.md)
- [演进路线与需求拆解](../design/演进路线与需求拆解.md)

本次落地 **REQ-021**，实现四项核心能力：
1. **DeepSeek Harness 底层隔离接入**：新增 `packages/agent-runtime` 独立适配层，精确锁定 `@deepseek-ai/dsh-*@0.3.0-rc.5` 与 `@deepseek-ai/cordis@4.2.1`，通过 `GatewayLlmAdapter` 唯一桥接至现有 `apps/model-gateway`。
2. **5 位标配 AI 员工说明书与 19 项官方标准 Skill 选配**：开箱即用默认勾选，支持公司级启停官方 Skill、创建/编辑/删除本公司自定义 Skill（仅结构化方法与检查规则，无任意代码/外部写工具）。
3. **活动级临时微调与成果页溯源**：支持新建/改写活动时临时增减 Skill（不修改公司默认），每次生成落盘 `execution_trace_json` 并在详情与审校面板展示「AI 执行溯源卡」。
4. **公司内部先行运行模式**：新增 `DOFWD_COMPANY_REGISTRATION_MODE=invite_only | open` 开关及平台管理后台「新建内部账号」入口。

## 2. 架构与安全硬约束

- **依赖隔离边界**：`apps/api`、`apps/worker`、`packages/governance`、`packages/contracts`、`packages/db` 均**严禁直接 import `@deepseek-ai/*`**，只允许依赖 `@dofwd-company/agent-runtime`。
- **LLM 唯一出口**：所有模型推理必须经由 `GatewayLlmAdapter` 调用 `apps/model-gateway`，确保密钥加密、人民币/美元分币种计费、月预算硬拦截与定价修复全链路生效。
- **工具最小授权**：首期仅提供只读上下文装配与结构化输出，不向 Agent 开放 shell、宿主机文件系统写权限或直接对外发布工具。
- **零破坏升级**：新增迁移 `0013_role_skills_and_trace.sql`；无绑定记录时回退官方默认 `defaultEnabled`；历史无 `execution_trace_json` 的老活动正常渲染。

## 3. 数据库变更（`0013_role_skills_and_trace.sql`）

- 新增 `enterprise_skill_bindings`（记录公司对官方 Skill 的启停覆盖）。
- 新增 `enterprise_custom_skills`（记录公司自建自定义 Skill，版本自增）。
- `campaigns` 新增可空字段 `selected_skill_keys`（JSONB）与 `execution_trace_json`（JSONB）。

## 4. 验收标准

- [x] `packages/agent-runtime` 精确锁定 `@deepseek-ai/dsh-*@0.3.0-rc.5` 与 `@deepseek-ai/cordis@4.2.1`；业务层零直接 `@deepseek-ai/*` 引用。
- [x] 所有经 `packages/agent-runtime` 发起的调用均走 `apps/model-gateway` 并计入 `model_requests` 账本。
- [x] 新建公司默认具备 5 位 AI 员工完整说明书与 19 项官方 Skill（按 ★ 标记默认启用），开箱即用。
- [x] 具备 `members:manage` 权限的成员可启停官方 Skill 及增删改本公司自定义 Skill；跨公司访问/修改返回 `403`。
- [x] 活动级 `selectedSkillKeys` 临时微调生效于该次执行，不修改公司默认配置；`execution_trace_json` 记录执行角色、生效 Skill 及版本、引用证据编号与模型请求号。
- [x] `DOFWD_COMPANY_REGISTRATION_MODE=invite_only` 下拒绝无邀请码/无待接受邀请的自由注册（`403`）；允许凭有效邀请链接或站内邮箱邀请注册；管理员后台可通过 `POST /api/admin/users` 直接创建内部账号。
- [x] 历史无溯源字段的老活动正常展示不报错。
- [x] 全部构建、类型检查、单元测试（38 + 2）、后端集成测试（15/15）与双视口 Playwright 视觉验收（8/8）通过。
