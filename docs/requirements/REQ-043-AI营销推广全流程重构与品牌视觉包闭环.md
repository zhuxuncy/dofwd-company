# REQ-043 AI 营销推广全流程重构与品牌视觉包闭环

- **阶段**：M34 全流程对话主驱动与品牌视觉包闭环
- **状态**：已验收
- **涉及角色**：全 4 岗协同（`role_positioning` 产品定位参谋 / `role_content` 内容创作专家 / `role_growth` 渠道增长分析师 / `role_analytics` 数据复盘参谋）

## 1. 已确认的产品决策（共 23 项共识）

### A. 顶层架构与协作模式（第 1–2 轮共识）
1. **对话主驱动**：聊天室是唯一日常主操作台，真人只负责提需求、看成品、拍板；左侧工具箱退居为「资产台账 + 数据看板 + 低频微调」。
2. **总控台混合接力**：在 `# 营销总控台` 一句话发起目标，由 AI 自动串联「定位 → 写稿配图卡片/视频 → 红线自检 → 投放建议」并在关键节点停下汇报；同时保留 4 位 AI 员工 1 对 1 私聊供随时单点微调。
3. **两段轻确认**：AI 跑完「定位与选题大纲」停下确认一次（支持勾选跳过直接出成品），再自动完成「文案 + 成品图/视频 + 红线体检」，最后只在聊天里停在「发布前最终审校」和「L4 经验入库」等待真人拍板。
4. **总控台显式发起 + 自动接力**：`# 营销总控台` 保留“普通讨论不插嘴”，输入框上方常驻「发起推广任务」快捷入口；全程在同一频道汇报。
5. **精简「推广发布」工具箱**：推广发布页瘦身为「进度看板 + 审批/外发包台账」，抽屉内手动生图、16 套风格预设、逐页卡片编辑器默认折叠进「更多微调选项」，并修复卡片底部按钮折行问题。

### B. 专题 1：L1 品牌视觉包细节
6. **双槽位 Logo 自适应**：1 张主 Logo + 可选「深色底反白 Logo」（均支持本地上传或粘贴公开 HTTPS 图片 URL）；深色主题卡片与视频片尾优先用反白 Logo，未传时自动给主 Logo 衬柔和浅色圆角底托，保证任何底色都清晰。
7. **L1 轻截图库 + 一键引用 L2 证据图**：截图带标题与适用场景标签（如“主界面全景 / AI 群聊 / 手机端”），支持一键引用已有 L2 有效证据图片（避免重复上传）；AI 做卡片或短视频分镜时自动按文案选最匹配的真截图。
8. **品牌主色 + 默认主题 + 3 套安全字体风格**：配置品牌主色（`#rrggbb`）、默认卡片主题，以及 3 套内置安全字体风格（现代无衬线 / 编辑人文 / 极客科技），零版权与乱码风险，统一图文卡片与视频字幕调性。
9. **保持平台最佳高清分辨率**：默认沿用各平台高清标准（如小红书 `1080×1440`），不额外堆叠尺寸档位选择器，保持界面清爽。

### C. 专题 2：短视频纳入 `# 营销总控台` 一键接力
10. **拆镜先确认再合成（支持勾选直出）**：定位确认后先在总控台吐出「分镜与口播确认卡」，真人扫一眼脚本点「确认并自动合成 MP4」（或点「进入视频工作台精剪」）；渲染完自动回挂活动并出「待审视频成品卡」（内联播放 + 红线体检）。
11. **真实截图 + 中文标题卡优先**：短视频镜头画面优先调用 L1 真实产品截图库与零费用高清中文标题卡，仅概念镜头按需调用 AI 生图，片尾自动带公司 Logo 与 CTA。
12. **云端优先 + 零费用本地中文配音兜底**：优先调用「公司模型」已启用的语音模型；未配置时自动降级为本机免费中文配音并在分镜卡标明来源，保证开箱即可出成片。

### D. 专题 3：实时进度、断点续跑与成本透明
13. **单张动态「接力进度卡」（不刷屏）**：在同一张卡片内实时推进步骤条（定位 ✓ → 写稿与出图 2/4 → 红线体检 → 投放建议），显示当前角色与耗时，完成后自动折叠过程并亮出最终成品交付卡。
14. **中途停止 + 断点续跑 + 智能降级**：支持中途「停止」并保留已完成步骤（不重复烧 Token）；若某步失败（如 AI 生图超时/缺生图模型），卡片内直接提供「重试本步」与「改用零费用纯主题卡片继续」按钮。
15. **成品卡轻量成本摘要 + 月度预算硬拦截**：成品卡底部用低调灰字标明本单分币种耗时与成本（如「文案 ¥0.04 · 卡片 ¥0」，绝不混加 CNY/USD），触达预算上限前直接拦截提醒。

### E. 专题 4：单人/多人审校、发布包导出、外链自动回挂与复盘闭环
16. **按团队人数自动适配审校交互**：单人公司（仅 1 位成员）成品卡直接显示「确认成品并解锁发布包」（一步完成审校记录 + 立刻展开复制/下载，仍保留红线体检与完整审计）；2 人及以上按「团队治理」规则显示指派审校人/双人复核状态，未获权者仅可查看与提修改意见。
17. **一键打包下载 ZIP + 一键复制 + 单图下载**：审批通过后原地切换为「发布包就绪」，支持一键打包下载 ZIP（含按顺序编号的成品图 / MP4 + SRT + 复制即用的 `发布文案.txt`）、一键复制标题正文标签、以及单图单独预览下载。
18. **原地回填发布外链 + 自动对接浏览器插件回流**：发布包卡片底部自带「贴入已发布外链 → 开启 1/3/7 天追踪」（也支持点「暂不填链接，仅标记已发布」）；浏览器插件同步创作者后台数据时按外链/标题自动回挂到对应活动。
19. **站内周期到期轻量提醒 + 人工触发周报（零静默烧 Token）**：当有活动满第 3/7 天或本周有新回流数据时，在 `# 渠道数据与复盘` 顶部提示「本周有 N 条已满周期，可一键生成复盘周报」，由真人触发周报卡 → 提炼 L4 经验 → 点「一键发起下周优化战役」跳回总控台闭环。

### F. 专题 5：真人 + AI「1+N 弹性协作模型」
20. **私聊打磨、群里交付（一键投递审校）**：1 对 1 私聊作为个人草稿桌，打磨满意后点「投递到 `# 营销总控台` 发起审校」，自动打包文案、全套图/视频与红线体检成为正式「待审成品交付卡」。
21. **单主责人防覆盖**：每条推广任务默认发起人为唯一主责人（负责人/管理员可转派）；仅主责人（及审校人打回时）可驱动 AI 覆盖正式版本，其他同事自由留言提建议而不误覆定稿。
22. **统一「待我处理」收件箱**：将左侧「我的任务」升级为统一「待我处理（红点数字）」收件箱，聚合 4 类事项（待确认定位/分镜、待我审校、待我外发/回填、普通派单），点选直接定位到对应聊天卡片原地办理，不新增侧栏工具箱菜单。
23. **按团队人数自动换挡与默认岗位接棒**：1 人公司隐藏指派下拉、一步确认解锁发布包；2 人及以上支持在「团队治理」预设默认审校人与各平台默认外发人，AI 交成品自动 `@审校人` 入「待我审校」，审校通过自动 `@渠道外发人` 入「待我外发」，回填外链后自动通知主责人已上线追踪。

## 2. 重构后的 6 阶段全流程架构

```mermaid
flowchart TD
    S0["阶段 0 · L1 品牌视觉包与证据底座\n主 Logo + 反白 Logo / 品牌色 / 默认主题 / 3 套安全字体\nL1 轻截图库（含场景标签 & 一键引用 L2 证据图）"]
    S1["阶段 1 · 一句话发起推广任务（# 营销总控台）\n常驻「发起推广任务」入口 / 复盘周报一键发起"]
    C1{"轻确认点 ①（可跳过）\n「定位与选题确认卡」\n受众 / 切入角 / 卖点与证据映射"}
    PROG["单张动态「接力进度卡」\n实时步骤条 + 耗时 + 停止 / 从失败步重试 / 降级纯主题卡"]
    S2A["阶段 2A · 图文接力（内容创作专家 + 渠道增长分析师）\n写稿 → 叠真 Logo 渲染高清中文卡片 → 红线体检 → 投放节奏与 UTM"]
    S2B["阶段 2B · 短视频接力（可选分镜确认卡）\n拆镜（优先真截图+标题卡）→ 云端/本地配音 → 渲染 MP4+SRT → 红线体检"]
    C2{"核心拍板点 ②（聊天原地闭环）\n「待审成品交付卡」（单人/多人自适应）\n文案 + 全套图/MP4 + 红线报告 + 分币种成本摘要"}
    REV["打回重做\n一句话写修改意见 → AI 自动改稿重出图 → 刷新成品卡"]
    S4["阶段 4 · 原地「发布包就绪」\n一键复制文案 + 下载 ZIP 发布包 + 上线落地页\n+ 原地回填发布外链（插件同步自动回挂）"]
    S5["阶段 5 · 站内周期提醒与复盘闭环\n# 渠道数据与复盘 顶部提示 → 人工触发周报卡\n→ 提炼 L4 经验 → 一键发起下周优化战役"]

    S0 --> S1 --> C1
    C1 -->|"确认交付 / 跳过定位"| PROG
    PROG --> S2A --> C2
    PROG --> S2B --> C2
    C2 -->|"打回让 AI 改"| REV --> C2
    C2 -->|"批准/确认通过"| S4 --> S5
    S5 -.->|"一键带入复盘结论启动下一轮"| S1
```

### 双路径核心时序（图文 / 短视频）

```mermaid
sequenceDiagram
    actor User as 真人（老板/运营）
    participant HQ as # 营销总控台
    participant Pos as 产品定位参谋
    participant Content as 内容创作专家
    participant Growth as 渠道增长分析师
    participant Sys as 视觉包 / 视频服务 / 红线与插件引擎

    User->>HQ: 点击「发起推广任务」（目标 + 渠道 + 图文/短视频 + 可选跳过定位）
    HQ->>Pos: 阶段 1 · 生成结构化定位与选题简报
    Pos->>HQ: 投递「定位与选题确认卡」
    User->>HQ: 点击「确认并继续」
    HQ->>HQ: 创建/更新单张动态「接力进度卡」（支持停止 / 失败重试 / 降级）
    HQ->>Content: 阶段 2 · 读取 L1 品牌视觉包与 L2 有效证据
    alt 图文路径
        Content->>Sys: 写稿 + 叠加主/反白 Logo 与安全字体渲染高清中文 PNG + 红线体检
    else 短视频路径
        Content->>HQ: 投递「分镜与口播确认卡」（支持直出或进视频工作台精剪）
        User->>HQ: 点击「确认并自动合成 MP4」
        Content->>Sys: 真截图+中文标题卡配画 + 云端/本机中文配音 + 渲染 MP4/SRT + 红线体检
    end
    HQ->>Growth: 补充发布节奏、冷启动动作与标准 UTM
    Growth->>HQ: 折叠进度卡并投递「待审成品交付卡」（含分币种轻量成本摘要）
    alt 需要修改
        User->>HQ: 填写修改意见并点「打回让 AI 改」
        HQ->>Content: 按驳回理由修订并投递新版成品卡
    else 通过（单人一步确认解锁 / 多人独立审校与双审）
        User->>HQ: 点击「确认成品并解锁发布包」或「批准通过」
        HQ-->>User: 原地解锁「发布包就绪」（一键复制 / 下载 ZIP / 上线落地页 / 回填外链）
        Sys-->>HQ: 浏览器插件同步后按外链/标题自动回挂活动数据
    end
```

## 3. 分阶段实施设计（Phase 1 – Phase 4）

### Phase 1 · L1 品牌视觉包 + 卡片自动叠真 Logo + 推广抽屉瘦身
- **数据库迁移**（`packages/db/migrations/0028_req043_brand_visual_pack.sql`、`packages/db/src/schema/marketing.ts`）：
  - 幂等为 `enterprise_product_profiles` 新增：
    - `brand_accent text NOT NULL DEFAULT ''`（品牌主色 `#rrggbb`）
    - `brand_default_theme text NOT NULL DEFAULT 'glass'`（默认卡片主题）
    - `brand_font_style text NOT NULL DEFAULT 'modern_sans'`（3 套安全字体：`modern_sans` 现代无衬线 / `editorial_serif` 编辑人文 / `tech_mono` 极客科技）
    - `brand_logo_json jsonb`（主 Logo 元数据：`{ id, objectKey, filename, mimeType, sizeBytes, sourceUrl?, uploadedAt }`）
    - `brand_logo_dark_json jsonb`（可选深色底反白 Logo 元数据）
    - `brand_screenshots_json jsonb NOT NULL DEFAULT '[]'::jsonb`（最多 8 张标准产品截图：`{ id, title, caption, sceneTags[], objectKey, filename, mimeType, sizeBytes, sourceUrl?, sourceEvidenceId?, uploadedAt }`）
  - 同步在 `enterprises` 表新增可选 `default_handoff_json jsonb`（`{ defaultReviewerUserId?, defaultPublisherByPlatform?: Record<string, string> }`，用于 ≥2 人团队预设默认审校人与各平台默认外发人，1 人公司自动隐藏）；
  - 向下兼容旧公司零影响。
- **防 SSRF 安全抓图服务**（新建 `apps/api/src/services/safe-image-fetch.ts`）：
  - 仅允许 `https://` 协议；
  - `dns.lookup` 校验所有解析 IP，拒绝环回（`127.0.0.0/8`、`::1`）、内网（`10/8`、`172.16/12`、`192.168/16`、`fc00::/7`）、链路本地/云元数据（`169.254/16`、`fe80::/10`）、CGNAT（`100.64/10`）；
  - 手动处理重定向（最多 3 跳，每跳复验 SSRF）；
  - 超时 10s、体积 ≤12MB，复用 `detectRasterMime` 校验真实 PNG/JPG/WebP 文件头魔数后落盘私有 S3。
- **品牌资产接口**（`apps/api/src/routes/product-profile.ts`）：
  - `POST /api/enterprises/:enterpriseId/product-profile/brand-assets`（支持 `multipart` 本地上传、JSON 公开 HTTPS URL 拉取，以及 `evidenceFileId` 一键引用 L2 证据图片）；
  - `GET /api/enterprises/:enterpriseId/product-profile/brand-assets/:assetId`（企业成员鉴权读取）；
  - `DELETE /api/enterprises/:enterpriseId/product-profile/brand-assets/:assetId`。
- **卡片自动叠加双槽位 Logo 与字体**（`apps/api/src/services/visual-card-renderer.ts`、`visual-assets-helper.ts`）：
  - `renderVisualCardPng` 支持 `brandLogoDataUri`、`brandLogoDarkDataUri`、`fontStyle`；深色主题优先用反白 Logo，缺省自动衬柔和浅色圆角底托；
  - `loadEnterpriseRasterImage` 同步打通 `brandAssetId` 与聊天上传的 `chatFileId`（按 `enterpriseId` + `roomId` 严格校验归属）。
- **前端 L1 视觉包配置**（`apps/web/src/pages/app/ProductProfileTab.tsx`、`ProductArticleView.tsx`）：
  - 在 L1「产品名片」下新增「品牌视觉包（主/反白 Logo · 品牌色 · 默认主题 · 安全字体 · 轻截图库）」。
- **推广发布抽屉瘦身**（`apps/web/src/pages/app/campaigns/CampaignStudioParts.tsx`、`apps/web/src/pages/app/growth/CampaignPublishPanel.tsx`）：
  - 默认仅保留成品图网格 + 一句话重做/加图 + 切换「高清中文卡片」+ 顶部「在总控台继续让 AI 改稿/出图」；
  - 16 套风格预设、张数、逐页卡片编辑器与底层手动表单折叠进「更多微调选项」；
  - 补充「上传本地图 / 粘贴公开图 URL / 选用 L1 品牌视觉包」接入条；
  - 修复卡片底部操作按钮折行问题（统一单行紧凑图标布局 `flex-wrap: nowrap`）。

### Phase 2 · `# 营销总控台` 一句话接力引擎 + 动态进度卡 + 断点续跑 + DSH MCP 补齐
- **契约扩展**（`packages/contracts/src/agent-chat.ts`、`schemas.ts`）：
  - `CHAT_CARD_TYPES` 新增 `'positioning_confirm'`、`'relay_progress'`、`'video_storyboard_confirm'`；
  - `chatCardActionSchema` 扩展 `confirm_positioning`、`relay_stop`、`relay_retry_step`、`relay_fallback_cards`、`confirm_video_storyboard`、`publish_landing_inline`、`backfill_publish_url`、`mark_published_without_url` 及 `review_approve` 的 `overrideGuardrails` / `overrideReason`。
- **可恢复接力编排器**（新建 `apps/api/src/services/campaign-relay.ts`、`apps/api/src/routes/chat.ts`）：
  - 新增 `POST /chat/rooms/:roomId/launch-campaign-relay`；
  - 持久化接力状态机（步骤清单、已完成产物 ID、当前步骤、失败原因、分币种成本累计 `costByCurrency`），通过 SSE 实时原地更新同一张 `relay_progress` 消息卡，避免频道刷屏；
  - 支持中途 `relay_stop`（取消后续步骤并保留已完成产物）、`relay_retry_step`（仅重试失败步，不重复烧已成功步骤 Token）、`relay_fallback_cards`（生图失败/缺模型时一键切零费用纯主题卡片继续）；
  - 发起及每步调用前校验月度预算上限（超限硬拦截并给出清晰提示）；
  - 阶段 2 自动完成：写稿 → 叠真 Logo 渲染高清中文 PNG（优先匹配 L1 场景截图）→ 运行 `evaluateCampaignGuardrails` 红线体检 → 置为 `in_review` → 补充渠道增长节奏与标准 `utm_campaign` → 折叠进度卡并投递新版 `review_request`；
  - `review_reject` 落库驳回理由后自动触发 `role_content` 修订并投递新版成品卡。
- **DSH 1 对 1 MCP 工具补齐**（`apps/api/src/dsh/mcp.ts`、`config.ts`）：
  - 新增 `company_get_brand_assets`、`company_ingest_image_url`、`company_submit_campaign_deliverable`（仅 `role_content`）；
  - 扩展 `company_generate_image` 与 `company_design_cards` 支持 `brandAssetId` / `chatFileId`；
  - `company_generate_image` 检测到 `prompt` 含 `http(s)://` 网址时拒绝直接生图并引导先调用 `company_ingest_image_url`，彻底杜绝把网址画成文字；
  - 升级 `catalogVersion: '3'` 触发运行中 DSH 容器热更新工具目录。
- **`# 营销总控台` 常驻入口 & 私聊一键投递审校**（`apps/web/src/pages/app/chat/AgentChatWorkspace.tsx`）：
  - 保持群聊普通讨论不插嘴，在输入框上方常驻轻量「发起推广任务」按钮（1 句话目标 + 选择平台/形态 + 可选跳过定位）；支持 `?room=<hqId>&launchGoal=...` 自动预填打开；
  - 在 1 对 1 DSH 私聊交付卡片/操作栏新增「投递到 `# 营销总控台` 发起审校」按钮，自动打包文案、全套图/视频与红线体检生成正式 `review_request` 卡；
  - **单主责人防覆盖**：默认 `assigneeUserId ?? createdByUserId` 为唯一主责人（负责人/管理员可转派）；仅主责人（及审校人打回时）可驱动 AI 覆盖正式版本，其他同事在群内留言提建议不会误覆定稿。

### Phase 3 · 聊天原地审校 + 一键 ZIP 发布包 + 外链自动回挂 + 短视频总控台接力
- **单人/多人自适应 `review_request` 待审成品交付卡**（`apps/web/src/pages/app/chat/ChatMessageCard.tsx`）：
  - 头部展示活动标题、平台 Logo、状态徽章；主体展示标题、可折叠正文、全套成品 PNG/MP4 缩略图与灯箱/内联播放、REQ-036 红线体检明细、渠道节奏与 UTM、底部一行低调分币种成本摘要（CNY/USD 绝不混加）；
  - 单人公司（仅 1 位成员）：直接显示「确认成品并解锁发布包」（一步完成审校记录 + 立刻解锁复制/ZIP 下载，仍严格执行红线阻断与完整审计）；
  - 多人团队（≥2 人）：按「团队治理」规则显示指派审校人/双人复核状态，未获权者仅可查看与提修改意见；
  - 审批通过后原地切换为「发布包就绪」：一键复制完整标题/正文/标签/UTM、一键下载 ZIP 发布包、单图单独预览下载、公开落地页原地一键上线、外发渠道原地「贴入已发布外链 → 开启 1/3/7 天追踪」（或「暂不填链接，仅标记已发布」）。
- **服务端 ZIP 发布包导出接口**（`apps/api/src/routes/campaigns.ts`）：
  - 新增 `GET /api/enterprises/:enterpriseId/campaigns/:campaignId/publish-pack.zip`（鉴权归属校验，流式/缓冲打包按顺序编号的成品图 / `video.mp4` + `subtitle.srt` + 复制即用的 `发布文案.txt`）。
- **浏览器插件同步自动回挂活动**（`packages/governance/src/channel-service.ts`）：
  - 同步创作者后台内容时，自动按归一化发布外链优先、标题次优尝试回挂到同企业 `approved`/`exported`/`published` 对应活动，免除手动抄数。
- **短视频总控台接力**（`apps/api/src/services/campaign-relay.ts`、`apps/api/src/video/project-service.ts`）：
  - 选择短视频形态时，定位确认后先投递 `video_storyboard_confirm` 卡（展示分镜、画面来源标明 L1 真截图/标题卡/按需 AI 生图、配音来源标明云端/免费本机中文兜底）；支持「确认并自动合成 MP4」与「进入视频工作台精剪」；片尾自动叠加公司主/反白 Logo 与 CTA，渲染完成后自动回挂活动并出带内联播放与红线体检的 `review_request` 卡。
- **统一「待我处理」收件箱与默认岗位接棒**（`apps/web/src/pages/app/chat/AgentChatWorkspace.tsx`、`apps/web/src/pages/app/MembersTab.tsx`、`packages/governance/src/chat-service.ts`）：
  - 在「团队治理」中（仅 ≥2 人展示）提供默认审校人与各平台默认外发人配置（`default_handoff_json`）；1 人公司发起任务时隐藏指派下拉、一步确认解锁发布包；
  - AI 交成品卡时自动 `@指定审校人` 并推入其「待我审校」；审校通过自动 `@渠道外发人` 并推入其「待我外发/回填」；外链回填后自动通知主责人已上线追踪；
  - 左侧「我的任务」原地升级为统一 **「待我处理（红点数字）」** 收件箱（不新增侧栏工具箱菜单），按 4 类聚合（待确认定位/分镜、待我审校、待我外发/回填、普通派单），点选直接跳转定位到对应聊天卡片原地处理。

### Phase 4 · 5→1 复盘闭环 + 全链路自动化与双端视觉验收
- **周期到期轻量提醒条**（`apps/web/src/pages/app/chat/AgentChatWorkspace.tsx`、`packages/governance/src/cohort-review-service.ts`）：
  - 在 `# 渠道数据与复盘` 顶部按实际快照检测满第 3/7 天或本周新回流条数，有数据时展示轻量提示条「本周有 N 条已满周期，可一键生成复盘周报」（零静默烧 Token，由真人点击生成）。
- **复盘周报卡衔接下一轮**（`apps/web/src/pages/app/chat/ChatMessageCard.tsx`）：
  - `cohort_weekly_report` 卡新增「一键发起下周优化战役」按钮，携带着高表现题材与待改进要点跳转 `# 营销总控台` 并预填「发起推广任务」弹窗。
- **全链路验证与目视审图**：补齐单测、集成测试与 Playwright `1440px` / `390px` 验收脚本并清理临时数据。

## 4. 严守的平台红线与约束

- 左侧工具箱严格保持 **5 项**（`知识与产品`、`推广与渠道`、`文件与草稿`、`公司模型`、`团队治理`）。
- AI 员工严格保持 **4 岗**（产品定位参谋、内容创作专家、渠道增长分析师、数据复盘参谋）。
- 完整保留 **Plan A 独立人工审校、多人双人复核、REQ-036 发布前红线阻断、L4 经验人工激活、跨企业租户隔离、CNY/USD 分币种核算绝不混加**。
- 公开 URL 拉取严格执行服务端防 SSRF 校验（仅 `https://`、DNS 解析 IP、重定向逐跳、超时、≤12MB、真实文件头魔数）。
- 不修改任何只读参考目录（`dofwd-assistant`、`Airumo_*`）。

## 5. 验收标准（已全部通过）

- [x] **Phase 1**：L1 品牌视觉包支持主/反白 Logo、品牌主色、默认主题、3 套安全字体及带场景标签的轻截图库（含一键引用 L2 证据图），跨企业 403 隔离，老数据兼容无异常。
- [x] **Phase 1**：`safe-image-fetch.ts` 单测覆盖公开 HTTPS 正常拉取，以及拦截 `http://`、`127.0.0.1`、`10.x`、`169.254.169.254`、重定向到内网、非法文件头与超 12MB 体积。
- [x] **Phase 1**：`visual-card-renderer.ts` 单测覆盖主/反白 Logo（含深色缺省浅色徽章底托）与 3 套字体在 4 套主题下输出有效高清 PNG；推广抽屉低频项默认折叠、支持上传/URL/L1 视觉包、卡片底部按钮无折行。
- [x] **Phase 2**：`# 营销总控台` 常驻「发起推广任务」，默认先出 `positioning_confirm` 卡；确认（或跳过）后通过单张动态 `relay_progress` 卡实时推进步骤，支持中途停止、失败步断点续跑与改用零费用纯主题卡片降级，月度预算超限硬拦截。
- [x] **Phase 2**：DSH MCP 工具补齐 `company_get_brand_assets`、`company_ingest_image_url`、`company_submit_campaign_deliverable`，且 `company_generate_image` 拒绝原始 URL 文本提示词。
- [x] **Phase 3**：`review_request` 按团队人数自适应（单人一步确认解锁、多人按独立审校/双审执行，均保留红线阻断与完整审计）；打回后自动触发 AI 修订并出新版成品卡。
- [x] **Phase 3**：审批后原地解锁「发布包就绪」（一键复制、服务端 `publish-pack.zip` 打包下载、单图下载、公开落地页上线、原地回填外链/仅标记已发布）；浏览器插件同步按外链/标题自动回挂活动数据。
- [x] **Phase 3**：短视频接力在定位后出 `video_storyboard_confirm` 卡（真截图+中文标题卡优先、云端/本机中文配音兜底并标注来源、片尾带公司 Logo 与 CTA），渲染完成自动回挂活动并出可内联播放的 `review_request` 卡。
- [x] **Phase 2–3（1+N 协作）**：1 对 1 私聊支持一键「投递到 `# 营销总控台` 发起审校」；单主责人防覆盖校验生效（非主责/非审校打回不可覆写正式版本）。
- [x] **Phase 3（1+N 协作）**：左侧「我的任务」升级为统一「待我处理（红点数字）」4 类聚合收件箱并直达对应聊天卡片；1 人公司隐藏指派下拉，≥2 人公司支持「团队治理」默认岗位接棒并在交付/审校通过/回填外链节点自动 `@提醒` 对应人员。
- [x] **Phase 4**：`# 渠道数据与复盘` 顶部按周期到期显示轻量提醒条（零静默烧 Token）；周报卡支持「一键发起下周优化战役」预填跳转 `# 营销总控台`。
- [x] **全量门禁**：`pnpm build && pnpm typecheck` 全包 0 错误，前后端单元测试与全量串行集成测试通过，Playwright 桌面 `1440px` / 移动 `390px` 实测并目视核查截图（工具箱 5 项、AI 4 岗、控制台 0 报错），清理临时测试数据。

## 6. 验收记录

- **数据库迁移**：幂等迁移 `packages/db/migrations/0028_req043_brand_visual_pack.sql` 已在本地 PostgreSQL 执行生效。
- **构建与类型检查**：`pnpm build && pnpm typecheck` 全 10 个工作区包通过（0 错误）。
- **自动化测试**：
  - `@dofwd-company/governance` 单测：**88/88 通过**（含 `evaluateCampaignEditAuthority` 单主责人防覆盖规则、Plan A / 双人复核回避）。
  - `@dofwd-company/web` 单测：**5/5 通过**。
  - 后端串行 API 与单测全套：**53/53 通过**（含 `req043-end-to-end-relay.test.js` **6/6**，覆盖 L1 品牌视觉包上传与跨企业 403、SSRF 拦截、`# 营销总控台` 定位确认 → Logo 高清卡片 → 红线体检 → 收件箱 → 单人审批解锁发布包 → `publish-pack.zip` 下载 → 外链回填 → `cohort-reminder` 与 `settings/handoff`）。
- **视觉与交互核验**：Playwright 桌面端 `1440×900` 与移动端 `390×844` 实测并目视审图通过（左侧工具箱严格 5 项、AI 员工严格 4 岗、控制台与页面 0 报错、移动端无横向溢出、卡片按钮单行无折行、`# 营销总控台` 悬浮发起条与滚动按钮布局整洁）。
- **实测捕获并修复的缺陷**：
  - `product-profile-service.ts` 品牌资产存储路径前缀校验误用证据前缀 `evidence/`，已拆分为独立的 `assertBrandAssetObjectKeyBelongsToEnterprise`（限定 `brand-assets/`）。
  - `campaign-relay.ts` 中 `resolveContentFormat` 曾将 `'xiaohongshu'` 误命中 `'x'`，已修正为精确匹配 `x` / `twitter`。
  - `CampaignStudioParts.tsx` 中 `kindBadgeLabel('reference')` 显示文案已修正为「参考图」。
  - `AgentChatWorkspace.tsx` / `ChatComposer.tsx` 悬浮输入条层级与「发起推广任务」磨砂底条/滚动按钮间距已修复并通过双端复验。
