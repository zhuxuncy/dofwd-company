# Docker 开发说明

`docker/compose.dev.yaml` 管理本项目本地依赖的三个中间件容器，宿主应用通过 `pnpm dev` 启动。

| 服务 | 镜像 | 宿主机端口 | 消费入口 |
| --- | --- | --- | --- |
| `postgres` | `postgres:18` | `127.0.0.1:15433` | `apps/api`、`apps/worker`、`pnpm db:migrate` |
| `redis` | `redis:7-alpine` | `127.0.0.1:16379` | `apps/api`（双会话、停派缓存、失效广播）、`apps/worker`（BullMQ） |
| `object-storage` | `chrislusf/seaweedfs:4.53` | `127.0.0.1:19334` | `apps/api`、`apps/worker`（M2 证据原件与营销素材） |

## 凭据初始化与启动

```sh
node docker/init-storage.mjs
docker compose -f docker/compose.dev.yaml up -d --wait
```

随机凭据写入 `.local/storage/`（目录 `0700`、文件 `0600`），仅挂入对应容器 `/run/secrets/*`。如需自定义端口，可在启动命令前覆盖 `docker/dev.env` 中的变量或在 `.env.local` 中配置。

## 停启与验证

```sh
docker compose -f docker/compose.dev.yaml ps
docker compose -f docker/compose.dev.yaml restart redis
curl -s http://127.0.0.1:3200/api/health
```

清空 Redis 后业务事实仍保存在 PostgreSQL；重启容器不会丢失任职、项目、停派记录和审计日志。
