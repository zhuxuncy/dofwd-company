# REQ-015 AI 营销推广公司实战工作台与 AIRumo 标杆闭环

## 背景与目标

`dofwd-company` 此前已完成九岗治理、多厂商模型管理、独立审查/核算与多租户底座，但前台界面仍以治理概念（`待我拍板 11`、`九岗团队`、`治理与权限`、`证据素材库`）为主，用户进入后难以直观开展真实营销推广工作。

本需求以 [https://airumo.cn/zh/](https://airumo.cn/zh/)（**AIRumo · 人与 AI 的会话空间**）作为首发标杆产品，将 `dofwd-company` 前台重构为**「固定营销流程 + 可替换产品档案」的通用 AI 营销推广公司实战工作台**：先将 AIRumo 的推广闭环打磨成熟，后续推广任意新产品只需新建公司并替换产品档案即可复用全流程。

## 范围与已确认决策

- **通用产品档案 + 一键标杆预设**：
  - 每家 AI 公司维护独立结构化 `enterprise_product_profiles`（产品名、一句话定位、官网链接、下载/体验链接、目标受众、核心卖点清单、使用场景、差异化优势、CTA 文案、品牌口吻、禁用话术）。
  - 提供「一键载入 AIRumo 官网档案」预设（基于 `airumo.cn/zh/` 公开信息），同时幂等补充 3 条可核验初始产品事实（`EV-AIRUMO-01 / 02 / 03`）。
- **四类真实营销物料**：
  - `xiaohongshu`（小红书图文）、`zhihu`（知乎深度回答）、`wechat_article`（公众号长文）、`short_post`（即刻 / X / 微信社群短帖）、`short_video`（短视频口播脚本与分镜表）、`landing_page`（专属推广落地页）。
- **前台极简业务化 + 治理收纳**：
  - 左侧导航精简为 2 组 5 项：**营销工作台**（`概览` / `产品档案与素材` / `推广内容与活动` / `数据复盘`）与 **团队与治理**（`团队与治理`，收纳模型配置、九岗团队与权限、紧急停派、推广项目与预算、运营与协同、审计日志）。
  - 完整保留既有历史直达路由（`/team`、`/projects`、`/operations`、`/evidence`、`/models`、`/governance`、`/audit`），不破坏已有验收链接。
- **创办即开干（兼容既有治理接口）**：
  - `POST /api/enterprises` 新增可选字段 `autoActivateTeam`（**后端默认 `false` 保持 M1 模板草案兼容性**；Web 创办页默认勾选 `true`，创办后自动完成冲突校验并激活推荐九岗，`Rev #1`、零草案阻拦）与 `productPreset`（`'none' | 'airumo'`）。
- **三类转化目标全闭环**：
  1. **官网下载/Web 体验导流**：公开推广落地页提供主 CTA 按钮，记录 `campaign_cta_clicks` 后带 UTM 参数跳转目标官网（如 `https://airumo.cn/zh/`）。
  2. **种子用户留资**：保留知情同意与访客去重，汇总至「数据复盘」线索列表。
  3. **曝光与互动数据回填 + AI 复盘**：支持人工回填阅读/播放、点赞、收藏、评论、转发与外链点击，汇总渠道效果并生成 AI 复盘建议。

## 核心规则与安全边界

1. **安全链接校验**：`websiteUrl`、`downloadUrl`、`destinationUrl` 与公开 CTA `targetUrl` 仅允许空值或合法 `http://` / `https://` URL，严禁 `javascript:`、`data:` 等危险协议。
2. **账号级模型路由透传**：`marketing-runner` 与新增 AI 营销能力（灵感选题 / 一键改写 / 复盘建议）均透传 `userId` 与 `routingPurpose` 至独立 `model-gateway`，自动复用用户在 REQ-013 配置的账号默认模型；未配置或使用 `synthetic_mock` 时均平稳运行。
3. **保留既有治理不变量**：A09 独立审查（禁止 AI 自审自批、同源回避、否决保留）、跨项目撤证自动挂起与脱敏引用、公开落地页未登录只读隔离（仅提供公开安全子集与只读 Logo 端点 `/api/public/p/:enterpriseSlug/logo`）、紧急停派全局拦截均保持不变。
4. **多租户隔离与零 N+1**：产品档案、分析汇总、线索查询、导流点击与指标回填全部严格按 `enterpriseId` 校验成员权限，统计查询使用 `groupBy` 批量聚合。
5. **自适应视觉规范**：沿用 Tahoe Liquid Glass 视觉体系与零硬编码容器像素宽高规则，覆盖 `1920×900`（浅色/深色）与 `390×844` 手机端；禁止原生 `alert / confirm / prompt`。

## 验收标准

| 编号 | 场景 | 可观察结果 |
| --- | --- | --- |
| M7-01 | 数据库迁移与幂等性 | 连续执行两次 `pnpm db:migrate` 成功；`0008_marketing_studio.sql` 创建 `enterprise_product_profiles`、`campaign_cta_clicks` 并扩展 `campaigns` 列 |
| M7-02 | 创办即开干与 M1 兼容 | `POST /api/enterprises` 传 `autoActivateTeam: true, productPreset: 'airumo'` 直接激活全部九岗（`Rev #1`、零草案）并初始化 AIRumo 档案与 3 条事实依据；不传时保持默认 `draft` |
| M7-03 | 产品档案校验与隔离 | `GET/PUT /product-profile` 持久化正常；非法 `javascript:` URL 返回 `400`；跨企业访问产品档案/分析接口返回 `403` |
| M7-04 | AI 灵感选题与结构化生成 | `/marketing/ideas` 与活动 `/generate` 走账号级模型路由，输出含标题候选、正文、标签、配图/分镜或落地页亮点的 `deliverablesJson` |
| M7-05 | AI 一键改写与人工审稿 | `/campaigns/:id/rewrite` 返回改写建议并支持采用保存；A09 独立审查通过后方可发布 |
| M7-06 | 公开落地页、导流点击与留资 | `/api/public/p/:slug/:campaign` 返回 `productProfile`、`destinationUrl`、`deliverablesJson` 与公开 Logo 地址；`cta-click` 累计点击，`conversions` 记录留资并去重 |
| M7-07 | 数据回填与 AI 复盘 | `/campaigns/:id/metrics` 保存曝光/互动后，`/marketing/analytics` 汇总准确，`/marketing/review-insights` 返回亮点/瓶颈/行动建议 |
| M7-08 | 多视口浏览器巡检 | `1920×900` 浅/深色与 `390×844` 下新工作台 5 项左侧导航、创办页、概览 4 步卡、产品档案、推广内容抽屉、公开落地页、数据复盘、团队与治理全部 `overflowX=false`、`consoleErrors=0`、`pageErrors=0`、`serverErrors=0` |
| M7-09 | 全量回归 | `pnpm build`、`pnpm typecheck`、`pnpm test:unit`、`pnpm test:integration`（原 9 个 + 新增 `m7_marketing_studio.test.ts` 共 **10/10**）全部通过 |
