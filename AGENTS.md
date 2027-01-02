# 开发指引

从 [系统架构](docs/系统架构.md) 确认职责和数据归属，从 [首项验收](docs/首项验收.md) 确认当前交付范围。新增功能前先写明用户行为、失败情形和可观察的验收标准，写入对应需求文档后再开始实现。旧项目 `Airumo-V5-20261222` 与 `dofwd-assistant` 只供查阅，本项目独立管理代码、依赖、身份、数据迁移、队列命名空间、配置和发布。

## 架构与治理不变量

1. **12 个权威状态域唯一写入方**。业务状态归属固定为：`access → control`、`budget → quota`、`activation → assembly`、`goal → goals`、`task → tasks`、`action → actions`、`handover → handoff`、`verdict → review`、`outcome → results`、`posting → ledger`、`proof → evidence`、`experience → memory`。`apps/api` 与 `apps/worker` 不得对业务表执行裸写，所有状态变更必须经过 `packages/governance` 对应域的服务方法。
2. **逻辑多企业强隔离**。所有企业业务表均带 `enterprise_id`。服务端只采信从会话与 `enterprise_memberships` 校验出的企业归属，绝不信任请求体或 URL 自报的企业标识。对象存储路径强制按 `enterprises/{enterpriseId}/...` 隔离，禁止暴露匿名桶直链。
3. **双会话与主客体分离**。用户会话（`dc_user_sid`）与平台管理员会话（`dc_admin_sid`）在 Cookie 与 Redis 前缀上完全分离。人类账号（`users`）与业务执行主体（`actors`，区分 `human` / `ai_agent`）分离；派工、审查、核算一律经 `control` 校验同源回避，换马甲、改名或换模型不解除关联回避。
4. **权威存储边界**。PostgreSQL 是唯一权威事实来源。Redis 仅承载会话、停派/版本快速失效缓存、BullMQ 队列与幂等锁，清空 Redis 后系统仍可从 PostgreSQL 重建权威状态。SeaweedFS S3 仅承载字节原件与快照，访问前须经 API 复核归属与当前证据有效性。
5. **生效凭据与紧急通道**。任职配置严格区分草案（`draft`）、预约生效（`scheduled`）、已生效（`active`）、已撤销（`revoked`）和已过期（`expired`）。生效须带 `expectedRevision` 乐观锁并在事务内重新校验冲突。紧急停派与接管通道独立于业务页面和任务队列。
6. **密钥与日志保护**。云端大模型 API Key 仅由 `apps/model-gateway` 使用本机私钥封装和解封。密码使用 `scrypt` 随机盐哈希。日志中严禁记录密码、会话令牌、API Key、原始用户私有内容。

## 编码与评审

半年后，未参与编写的同事应能找到一条规则、以小改动完成需求，并验证原有行为。

- 函数签名和变量名说明业务意图、输入和必要的单位。注释记录设计原因、来源和需要守住的约束。
- 一个函数保持一致的抽象层级。业务判断可以用普通值测试（如 `packages/governance/src/control-rules.ts`）。让数据库、Redis、对象存储、网络、时钟和文件系统通过可替换的边界进入；事务、并发、隔离和恢复另用真实基础设施验证。
- 同一业务规则归一个模块维护。评审时分别考虑增加字段、更换供应商和移除功能会波及哪些模块。只有因同一业务原因一起变化的规则才合并。
- 在系统边界验证外部输入和第三方响应（使用 Zod Schema），失败时说明哪个操作或字段有问题。沿用 `DomainError` 统一错误表达，区分输入有误、未认证、权限不足、冲突、回避冲突、紧急停派、可重试故障和永久失败。
- 将实际可能发生的边界情况写成用例，包括空输入、首尾边界、并发写入、乐观锁冲突、撤权、关联回避、停派拦截和超时。修复关键缺陷时保留能复现它的回归测试。
- 先核对复杂度、批量访问和数据库查询次数。优化热点前测量基线，并在相关注释或提交说明里记录条件和结果。
- 超过三层嵌套、五十行函数、四个参数、含义模糊的布尔参数、全局可变状态、职责模糊的工具模块和久留的临时方案，都是复查职责的信号。
- 遵循项目统一的命名、日志、目录和排版约定，约定变化单独评审。每次变更围绕一个独立可验证的目的，目标是约二十分钟能评审。提交说明交代改了什么、为什么改。文档说明设计取舍和运行方式。

## 前端布局与自适应规范

1. **禁止写死容器宽高**。页面主容器、面板、卡片、弹窗和抽屉不得写死固定像素 `width`、`height` 或过窄的 `max-width`（避免宽屏两侧大片空洞、窄屏溢出裁切）。布局一律使用 `100%`、`flex: 1`、`clamp(...)`、`min(..., calc(100vw - ...))` 和 `auto-fit` 响应式网格（`minmax(min(..., 100%), 1fr)`）。
2. **高度由内容驱动**。顶栏、按钮、导航项、Tab、筛选胶囊、弹窗与抽屉不得用刚性 `height` 截断内容；一律采用 `min-height` + `padding-block`。需要滚动的区域使用视口相对高度（如 `max-height: min(44dvh, 24rem)`）。
3. **原子元素例外**。仅头像、图标容器、状态圆点等小尺寸原子图形（通常 `6px–42px`）允许固定宽高。
4. **避免孤立空列**。多列卡片网格优先使用 `auto-fit` 而非 `auto-fill`，确保卡片数较少（如 3 张模板卡）时在宽屏上均匀铺展、不留下空列。
5. **多视口验收**。涉及布局或样式的改动，至少核验超宽/桌面（如 `1920×900` / `1440×900`）、展开与折叠侧栏、手机端（`390×844`）三种状态无横向溢出、无大片异常留白与裁切。

## 基础表单组件自研规范

1. **禁止使用浏览器默认控件外观**。严禁在业务页面直接编写原生 `<select>`、`<input type="checkbox">`、`<input type="radio">`、`<input type="date">`、`<input type="datetime-local">`、带原生上下箭头的 `<input type="number">`、`<input type="range">`，新代码亦不得使用裸 `<input>` / `<textarea>`。
2. **统一从自研组件库导入**。所有下拉、单行输入、数值输入、多行文本域、勾选框、开关与日期/日期时间选择器一律从 `apps/web/src/components/form` 导入：`AppSelect`、`AppInput`、`AppNumberInput`、`AppTextarea`、`AppCheckbox`、`AppSwitch`、`AppDatePicker`。
3. **跨主题与防回退守卫**。新增或扩展表单组件必须沿用 `tokens.css` 语义变量、`light-dark(...)` 与统一焦点环；`apps/web/src/components/form/form-controls.test.ts` 包含静态扫描守卫，禁止上述原生控件回退。

## 项目独立性

- 开发时先初始化本机凭据并拉起本项目的 Docker Compose 中间件（PostgreSQL 18 / Redis 7 / SeaweedFS 4.53），再从仓库根目录运行 `pnpm dev` 启动 `apps/` 下的 Web、API、Worker 和模型网关。
- 新增容器前写明哪个运行入口消费它，以及怎样验证停启后的行为。
- 所有测试使用独立测试数据库或合成账号，不污染日常开发库。默认端口与 `dofwd-assistant` 完全错开，支持并行开发。
