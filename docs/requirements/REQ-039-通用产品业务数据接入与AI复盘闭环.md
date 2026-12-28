# REQ-039：通用产品业务数据接入与 AI 复盘闭环

- 状态：已验收
- 阶段：M30 产品业务数据与全链路漏斗
- 数据库迁移：`0024_product_analytics.sql`（幂等新建 3 张表）
- 对接指南：[产品运营数据 Webhook 接入指南](../guides/产品运营数据Webhook接入指南.md)
- 关联需求：[REQ-026](REQ-026-五平台创作者渠道双轨采集与权限看板.md)、[REQ-030](REQ-030-托管官方DeepSeekHarness引擎与Web协议重构.md)、[REQ-035](REQ-035-浏览器插件渠道同步协议与服务端接口.md)、[REQ-037](REQ-037-推广与渠道合并重构.md)

## 1. 背景与目标

`dofwd-company` 当前已具备「外部 5 大创作者渠道数据」（曝光、互动、粉丝、点击），但缺少流量进入产品官网后的「下半段真实漏斗」（官网访客、下载点击、产品注册、7 日激活率、DAU/WAU/MAU、留存与业务自定义指标）。

以标杆公司 Airumo 的运营后台（`op.airumo.cn`）为例，对方研发团队正在持续迭代日活等新指标。为了避免为单个产品写死数据结构，同时支持任意公司接入自研后台、PostHog、Umami、Plausible 或 GA4，本次落地平台通用的 **「产品业务数据接入」** 能力：

1. **标准可选字段 + 自由扩展 `customMetrics`**：所有核心指标均允许为空，同日可由多个定时任务分批推送并自动合并（`COALESCE` + JSONB 合并），未来业务后台上线 DAU / 留存 / 付费等新指标时零改库、直接补传即可生效。
2. **标准 HMAC-SHA256 Webhook 接收协议**（含 `/ping` 连通测试与 `submissionId` 幂等去重），附带页面内「一键复制对接文档」，方便直接发给产品研发团队接入。
3. **兼容快捷录入 / JSON 导入**，在开发团队完成对接前也能随时补录数据给 AI 员工复盘。
4. **AI 员工只读 MCP 工具 `company_get_product_analytics`**（并在 `company_get_analytics` 中附带摘要），打通从外部内容曝光到产品真实激活与活跃的完整复盘闭环。

## 2. 数据库与安全设计

- `product_analytics_sources`：数据源登记（密钥 AES-256-GCM 加密存储，Token 仅存 SHA-256 哈希与尾号提示，接口绝不泄漏明文密钥/哈希）。
- `product_analytics_daily_snapshots`：按 `(enterprise_id, source_id, snapshot_date)` 唯一，支持标量字段 `COALESCE` 合并、`custom_metrics_json` 键值合并以及明细数组（来源、UTM、热门页面）非空覆盖。
- `product_analytics_sync_runs`：同步与导入运行审计记录。
- **权限边界**：
  - 查看数据源与看板：`analytics:view` / `channels:view` / `channels:manage` 任一；
  - 新建/编辑/停用/删除/轮换密钥/手动导入：`channels:manage`；
  - Webhook 外部入口：仅校验专属签名（`x-product-webhook-signature: sha256=<hmac>`）或 Token（`x-product-webhook-token`），停用源返回 403，错误凭据返回 401。

## 3. 前端入口与展示

纳入「推广与渠道 → 效果与成本」子视图切换：**`推广效果复盘`** | **`产品运营数据`** | **`模型用量与成本`**（支持 URL `?tab=product` 直达）。

- 无数据源时展示 `ToolEmptyState` 引导接入；
- 有数据源时展示：紧凑 `.tp-stat-bar`、全链路转化漏斗（`ConversionFunnelChart`）、访问来源排行（`HorizontalBarChart`）、自定义业务指标网格、UTM 活动归因表、每日趋势明细表及折叠同步记录；
- `ProductAnalyticsSourceDrawer`（`DetailDrawer width="lg"`）：支持创建/编辑/启停/删除数据源、查看推送 URL 与 `/ping` 地址、轮换密钥、**一键复制完整对接 Markdown 文档**，以及快捷表单 / JSON 导入。

## 4. 非目标

- 不为 `op.airumo.cn` 或任何特定产品编写耦合爬虫或硬编码字段映射。
- 不修改只读目录（`Airumo_V4.2`、`Airumo-V5-*`、`dofwd-assistant`）。
- 不变更 `@deepseek-ai/*` 隔离边界。

## 5. 验收标准

- [x] `0024_product_analytics.sql` 幂等执行两次无报错（在 `req039-product-analytics-api.test.ts` 中实测通过）。
- [x] `pnpm build && pnpm typecheck` 全 8 个包 0 报错通过（自定义指标卡片调整后 web build 复验通过）。
- [x] `packages/governance`（2/2 PASS）与 `apps/web` `growthHubState.test.ts`（4/4 PASS）单元测试全绿。
- [x] 新增集成测试 `req039-product-analytics-api.test.ts` 并确认全量 `node --test --test-concurrency=1 apps/api/dist/test/*.test.js`（**33/33 PASS**，24.4s）零回归通过。
- [x] 本地 API daemon 已重启加载新路由与 `company_get_product_analytics` MCP 工具（`task-4572`）。
- [x] Playwright 双视口（`1440×900` & `390×844`）完成看板、对接抽屉、分批 HMAC Webhook 推送合并与移动端人工截图核验（0 报错、0 水平溢出，临时企业已清理），并修复自定义指标卡片宽度/换行细节后二次复验通过。
  - 截图产物：`req039-dashboard-1440.png`、`req039-dashboard-lower-1440.png`、`req039-drawer-1440.png`、`req039-mobile-390.png`。
- [x] 验收通过后已将本文件与 `docs/requirements/README.md` 状态更新为「已验收」。
