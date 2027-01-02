# REQ-071：DSH 技能调用名规范化与可发现性修复（阶段 ①）

- **阶段**：M62 DSH 技能可发现性修复
- **状态**：已实现（自动化测试与容器加载器实测全绿，待真实模型写稿复验）
- **来源**：《岗位与专业能力包调整建议书 v1.5》阶段 ①（基于基线 `88e4f23` 实测发现）

## 1. 背景与问题

DSH 容器内 `@deepseek-ai/dsh-skill-filesystem` 使用 `@deepseek-ai/dsh-skill` 的 `isSkillName` 校验 `SKILL.md` 的 `name` 字段，仅接受小写英文字母、数字及分段连字符（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`），并要求 `description` 非空。

此前实现存在三处缺陷：

1. `renderSkillMarkdown` 将中文显示名直接写入 `SKILL.md` 的 `name` 字段；
2. `collectCompanyRoleSkillBundles` 写入的目录名保留了 `.` 与 `_`；
3. 企业启停、增删、导入或回滚技能后，未触发 DSH 容器目录刷新，且 `write-runtime.mjs` 不会清理已无启用技能的旧角色目录。

这导致全部 36 项官方技能在 DSH 容器内的实际可读率为 `0 / 36`。

## 2. 本期范围与边界

- **包含**：
  - 在 `@dofwd-company/contracts` 新增纯 JS（无 `node:*` 依赖）的 DSH 调用名校验、映射、确定性冲突消解与 `renderDshSkillMarkdown` 渲染工具；
  - 仅在 DSH 适配层（`collectCompanyRoleSkillBundles`）输出符合 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` 的调用名（如 `content-xiaohongshu-note`），并保留 `display_name` 与业务键 `skill_key`；
  - 对空 `triggerHint` 提供非空 `description` 兜底，避免被 DSH 加载器静默丢弃；
  - 更新 `buildRolePersona` 中 A04 第 0 步技能提示示例为规范化调用名；
  - 收紧 `docker/dsh/write-runtime.mjs` 的 `SAFE_SKILL_KEY` 校验，并清理已无启用技能的旧角色目录；
  - 在全部技能变更 API（官方开关、自定义增删改、附件增删、版本回滚、ZIP 导入）及 `company_toggle_skill` MCP 工具写库后触发异步 `syncCompanyConfig` 刷新；
  - 通过单测、API 集成测试与真实 `dofwd-company-dsh:dev` 容器加载器实测验证。
- **不包含**：
  - 不改动九岗（A01–A09）组织结构或审批/核算权限；
  - 不引入能力包（Pack）数据模型、UI 或分级目录（留待阶段 ② 另行评审立项）；
  - 不修改 `renderSkillMarkdown` 与 `parseSkillMarkdown` 的现有行为，保持数据库、UI 与 ZIP 导入导出向后兼容。

## 3. 必验条件与验收标准

1. **全量可读性**：全部 36 项官方技能（含 T01）经 `resolveDshSkillInvocationNames` 与 `renderDshSkillMarkdown` 渲染后，逐份满足 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`、零冲突、非空 `description`、保留中文 `display_name` 与原业务键 `skill_key`，且经真实 `dofwd-company-dsh:dev` 容器内 `@deepseek-ai/dsh-skill-filesystem` 加载器读取达到 `36 / 36`。
2. **A04 默认范围**：A04 默认启用技能在容器内精准列出 `12 / 12` 项，未启用技能不可见。
3. **确定性冲突消解**：同岗下官方技能与自定义技能发生 slug 冲突时，官方技能保留标准调用名，自定义技能确定性追加 `-<8位哈希>` 后缀（必要时追加 `-2` 等序号）并记录告警日志；纯中文/符号业务键回退为 `skill-<8位哈希>`；空 `triggerHint` 仍生成非空 `description`。
4. **热刷新与旧目录清理**：通过 `PATCH /api/enterprises/:enterpriseId/skills/official/:skillKey` 停用技能后，stub DSH 目录中对应技能目录被移除；停用某岗位全部技能后，该岗 `skills/` 下目录全部清空；重新启用后目录恢复。
5. **回归兼容**：`pnpm build`、`pnpm typecheck`、`pnpm test:unit` 及 `req022-skill-packages.test.js`、`req030-dsh-manager-proxy.test.js`、`req071-dsh-skill-discoverability.test.js` 全部通过。

## 4. 验证记录（2026-12-30）

- `pnpm build` & `pnpm typecheck`（全 12 包）：通过。
- `pnpm test:unit`：`127 / 127` 通过（新增 2 条 REQ-071 单测覆盖 36 项官方技能映射、冲突哈希、空描述兜底与非法调用名拒绝）。
- `req022-skill-packages.test.js`：通过（`renderSkillMarkdown` / `parseSkillMarkdown` 与 ZIP 导入导出兼容未受影响）。
- `req071-dsh-skill-discoverability.test.js`：通过（默认 A04 输出 12 项、启用全量输出 36 项零冲突、API 启停自动热刷新、停用角色全部技能后清空旧目录、非法目录名被 `write-runtime.mjs` 拦截）。
- `req030-dsh-manager-proxy.test.js`：新路径 `role_a07/skills/positioning-goal-breakdown/SKILL.md` 及 frontmatter 断言已通过；用例后段既有 `POST /chat/rooms`（`dm_ai`）因 REQ-047 已下线返回 `410 LEGACY_IM_RETIRED`（本次未改动）。
- 真实 `dofwd-company-dsh:dev` 容器内 `@deepseek-ai/dsh-skill-filesystem` + `@deepseek-ai/dsh-skill` 加载器实测：
  - 全量官方技能：`discovered: 36, loaded: 36, warnings: [], loadErrors: []`；
  - A04 默认启用技能：`discovered: 12, loaded: 12, warnings: [], loadErrors: []`。
- 说明：`CompanyDshManager` 启动/同步容器时直接读取宿主机 `docker/dsh/write-runtime.mjs` 并通过 `docker exec` 注入执行，无需重建 DSH 基础镜像；重启本地 `pnpm dev:lan` 后自动对运行中容器生效。
