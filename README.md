# dofwd-company

`dofwd-company` 是面向多企业、人机协同的 **AI 公司经营与治理平台**（Airumo V5 Web 正式版重构）。它完整继承 Airumo V5 V2.3 的九岗治理、独立审查回避、独立核算、撤证级联、预算对账与紧急停派规则，同时采用清晰的 TypeScript Monorepo、标准中间件（PostgreSQL 18 + Redis 7 + SeaweedFS S3）和 `dofwd-assistant` 同款 Tahoe Liquid Glass 工作台设计体系，支持真实团队协作与营销推广落地（如机器人小组推广）。

| 入口 | 内容 |
| --- | --- |
| [文档索引](docs/README.md) | 架构、需求、验收与运维入口 |
| [系统架构](docs/系统架构.md) | 模块边界、12 权威状态域、中间件职责与 M1–M4 路线 |
| [首项验收](docs/首项验收.md) | M1–M4 全量验收清单与实测记录 |
| [部署与运维手册](docs/部署与运维手册.md) | 发布升级、密钥隔离、备份恢复与常见故障处置 |
| [开发指引](AGENTS.md) | 治理不变量、编码规范与评审准则 |
| [Docker 开发说明](docker/README.md) | 中间件端口、凭据初始化与停启验证 |

## 端口规划（与 `dofwd-assistant` 错开）

| 服务 | 默认地址 | 说明 |
| --- | --- | --- |
| Web 工作台 (`apps/web`) | `http://127.0.0.1:5190` | 亮/暗双主题，`/api` 代理至 API |
| REST + SSE API (`apps/api`) | `http://127.0.0.1:3200` | 健康检查 `/api/health` |
| 模型网关 (`apps/model-gateway`) | `http://127.0.0.1:3202` | 独立进程托管大模型密钥（AES-256-GCM 封装加密、OpenAI 兼容/Gemini/Mock、幂等回执） |
| PostgreSQL 18 | `127.0.0.1:15433` | 唯一权威事实库 `dofwd_company` |
| Redis 7 | `127.0.0.1:16379` | 双会话存储、控制失效广播、BullMQ 队列 |
| SeaweedFS S3 | `127.0.0.1:19334` | 私有对象存储桶 `dofwd-company-files` |

## 本地开发

环境要求：Node.js `24.22.3`（见 `.nvmrc`）、pnpm `10.17.0`、Docker Compose。

```sh
# 1. 安装依赖
pnpm install

# 2. 初始化本机随机凭据（写入 .local/storage，权限 0700/0600，不入 Git）
node docker/init-storage.mjs

# 3. 拉起 PostgreSQL 18、Redis 7、SeaweedFS 对象存储
docker compose -f docker/compose.dev.yaml up -d --wait

# 4. 执行数据库迁移
pnpm db:migrate

# 5. 初始化首个平台管理员（独立登录 /admin/login）
pnpm admin:init site-admin '<your-strong-password>'

# 6. 启动 Web、API、Worker、模型网关
pnpm dev
```

也可分别启动单个服务：`pnpm dev:web`、`pnpm dev:api`、`pnpm dev:worker`、`pnpm dev:gateway`。

## 工程检查

```sh
pnpm typecheck          # 全仓库 TypeScript 严格类型检查
pnpm test:unit          # 纯核心治理规则单元测试
pnpm test:integration   # 真实 PG + Redis + SeaweedFS 集成与治理反例测试
pnpm build              # 全量构建
```

## 开源协议

本项目采用 [Apache-2.0](LICENSE) 开源协议，第三方组件许可说明见 [NOTICE](NOTICE)。
