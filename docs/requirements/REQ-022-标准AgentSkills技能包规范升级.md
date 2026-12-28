# REQ-022 · 标准 Agent Skills 技能包规范升级

- **阶段**：M13.5 Skill 规范
- **状态**：已验收
- **迁移**：`packages/db/migrations/0014_skill_packages.sql`
- **关联设计**：[AI 角色、Skill 选配与分层知识记忆体设计](../design/AI角色Skill选配与分层知识记忆体设计.md)

## 1. 背景与目标

`REQ-021` 已完成 DeepSeek Harness 隔离运行时接入、5 位 AI 角色说明书、19 项官方 Skill 与自定义 Skill 选配。现按标准 **Agent Skills 技能包规范** 进行全面升级，使官方技能与企业自定义技能均遵循统一可移植的目录结构：

```text
{skill-name}/
├── SKILL.md       # ★ 技能定义（必须：YAML Frontmatter + Markdown 正文）
├── references/    # 参考资料（可选）
├── scripts/       # 可执行脚本（可选，企业上传默认禁止自动执行）
└── templates/     # 模板文件（可选）
```

## 2. 功能范围与契约

1. **共享 `SKILL.md` 解析与渲染（`packages/contracts`）**
   - 纯 TS、零 Node 内置依赖，前后端共用 `parseSkillMarkdown`、`renderSkillMarkdown`、`skillKeyToDirName`、`validateSkillFileRelativePath`。
   - Frontmatter 支持 `name`、`description`、`skill_key`、`role`、`default_enabled`、`version`、`output_format`、`guards`（兼容 `guard_checklist`）。
   - 兼容外部仅含 `name` + `description` 的最小标准 `SKILL.md`（缺少 `role` 时取导入指定目标角色）。
   - `SkillDefinition` 新增 `skillMd` 与 `files: SkillPackageFile[]`；`ExecutionTraceSkillRef` 新增可选 `loadedFiles?: string[]`。
2. **19 项官方标准技能真实落盘与运行时加载器（`packages/agent-runtime`）**
   - 在 `packages/agent-runtime/skills/{skill-dir}/` 落地全部 19 项官方标准 Skill 的 `SKILL.md`。
   - 为高频技能补充真实的 `references/` 与 `templates/` 文件（不少于 8 个目录包）。
   - 运行时加载器 `skill-loader.ts` 读取并缓存官方包，提供文件安全读取与路径校验。
   - `assembleRoleContext` 按优先级注入激活技能的 `references/` 与 `templates/`（排在 L1 红线、L2 证据、角色说明书、Skill 正文之后，按字符预算裁剪；严禁注入 `scripts/`），并将实际注入的 `loadedFiles` 写入 `executionTraceJson`。
3. **持久化与对象存储（`packages/db` + SeaweedFS S3）**
   - `enterprise_custom_skills` 增加可空 `skill_md text` 字段；历史记录为 `null` 时自动用 `renderSkillMarkdown` 合成标准 `SKILL.md`。
   - 新增 `enterprise_skill_files` 表存储附件元数据（`category`、`relative_path`、`filename`、`object_key`、`mime_type`、`size_bytes`、`sha256`、`execution_policy`）。
   - 附件文件内容存储在 SeaweedFS S3 的企业隔离前缀 `enterprises/{enterpriseId}/skills/{customSkillId}/{relativePath}` 下；删除附件或自定义技能时同步清理 S3 对象。
4. **标准 `.zip` 技能包导入导出与 API（`packages/governance` + `apps/api`）**
   - 零外部依赖 PKZIP 2.0 解析/打包（`node:zlib` + `node:crypto`），支持 Stored 与 Deflate，校验 CRC32。
   - 导入安全防线：防 Zip Slip（拒绝 `..`、绝对路径、反斜杠、NUL 字节、UNIX 符号链接）、防 Zip Bomb（单文件解压上限与总解压大小控制）、拒绝二进制内容、扩展名白名单；上限：压缩包 ≤ 2MB、解压总计 ≤ 2MB、最多 30 个文件、单文件 ≤ 512KB、`SKILL.md` ≤ 128KB。
   - `scripts/` 安全边界：企业上传包与单文件上传中的 `scripts/` 强制 `executionPolicy = 'disabled_untrusted'`，仅托管展示与导出，严禁在宿主机自动执行。
   - API 端点：
     - `GET /api/enterprises/:enterpriseId/ai-roles`：返回含 `skillMd` 与 `files[]` 的完整技能定义。
     - `POST/PATCH /api/enterprises/:enterpriseId/skills/custom`：支持 `skillMd` 源码或结构化表单双向同步。
     - `GET /api/enterprises/:enterpriseId/skills/official/:skillKey/files?path=...`：官方技能附件文本预览。
     - `POST /api/enterprises/:enterpriseId/skills/custom/:skillId/files`：上传自定义技能附件（`members:manage`）。
     - `GET /api/enterprises/:enterpriseId/skills/custom/:skillId/files/:fileId`：自定义技能附件预览（企业成员）。
     - `DELETE /api/enterprises/:enterpriseId/skills/custom/:skillId/files/:fileId`：删除自定义技能附件（`members:manage`）。
     - `POST /api/enterprises/:enterpriseId/skills/custom/import-zip`：导入标准 `.zip` 技能包（`members:manage`）。
     - `GET /api/enterprises/:enterpriseId/skills/:skillKey/export.zip`：导出官方或自定义技能的标准 `.zip` 技能包（企业成员）。
5. **前端体验（`apps/web`）**
   - AI 员工角色抽屉顶部说明标准 Agent Skills 包规范。
   - 官方/自定义技能卡片支持展开 `SkillPackagePanel`：查看 `SKILL.md` 源码、分组浏览 `references/` / `templates/` / `scripts/`（`scripts/` 显式标注 `仅托管展示 · 禁止自动执行`）、点击文件预览、自定义技能支持上传/删除附件（`ConfirmModal`）、所有技能支持 `导出 .zip`。
   - 自定义技能区新增 `导入 .zip 技能包` 按钮，新建/编辑表单支持「可视化表单 | `SKILL.md` 源码」双模式切换。
   - 活动详情与审校面板 `ExecutionTraceCard` 展示各步骤技能加载的 `loadedFiles`。

## 3. 兼容与安全要求

- 不修改任何只读姐妹仓库（`Airumo_V4.2`、`Airumo-V5-20261222`、`Airumo-V5-preview`、`dofwd-assistant`）。
- `@deepseek-ai/*` 仍严格隔离在 `packages/agent-runtime`。
- 跨企业读写/删除/预览自定义技能附件与导入导出返回 `403`。
- 历史 `enterprise_custom_skills` 与 `enterprise_skill_bindings` 记录无需手工迁移数据即可正常使用与导出。

## 4. 必验验收清单

- [x] 19 项官方标准 Skill 全部以 `{skill-name}/SKILL.md` 目录包形式真实落盘并通过解析校验，高频技能附带真实 `references/` 或 `templates/`。
- [x] `parseSkillMarkdown` / `renderSkillMarkdown` 与最小标准 Frontmatter 兼容单测通过。
- [x] `.zip` 导入正常包成功；缺 `SKILL.md`、Zip Slip 路径穿越、超限包、非法扩展名/二进制文件均被拒绝并返回 `400`。
- [x] 企业上传的 `scripts/` 文件强制标记 `disabled_untrusted`，UI 清晰提示「仅托管展示 · 禁止自动执行」，且永不被宿主机执行或盲注进提示词。
- [x] 自定义技能支持「可视化表单 / `SKILL.md` 源码」双模式新建与编辑、附件上传/预览/删除（DB 与 S3 同步清理），跨企业访问返回 `403`。
- [x] 官方与自定义技能均支持 `.zip` 导出并可重新导入往返一致。
- [x] `assembleRoleContext` 按预算注入 `references/` 与 `templates/`，L1/L2 永不裁切，且活动生成 `executionTraceJson` 真实记录 `loadedFiles`。
- [x] 迁移 `0014_skill_packages.sql` 幂等通过；`pnpm build && pnpm typecheck && pnpm test:unit && pnpm test:integration` 全绿，零回归。
- [x] Playwright 双视口（`1440×900` 与 `390×844`）功能与视觉检查通过，0 console/page error，0 水平溢出。
