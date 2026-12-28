# 产品运营数据 Webhook 接入指南（v1）

本指南面向接入 `dofwd-company` 的产品研发团队。接入后，贵司后台可每天定时将官网流量漏斗、产品注册、激活、日活（DAU）及任意业务自定义指标推送到本平台，供数据看板与 AI 员工直接分析复盘。

> 所有指标字段均为**可选**，未上线的指标留空不传即可；后续新版本上线日活、留存或付费指标时，直接补传对应字段即可自动生效，无需双方修改表结构。

---

## 1. 获取接入凭证

在 `dofwd-company` 进入：**推广与渠道 → 效果与成本 → 产品运营数据 → 接入数据源**。

创建数据源后，系统会提供：
- **推送地址（POST）**：`<PLATFORM_ORIGIN>/api/webhooks/product-analytics/<SOURCE_ID>`
- **连通测试（GET）**：`<PLATFORM_ORIGIN>/api/webhooks/product-analytics/<SOURCE_ID>/ping`
- **Webhook Token** 与 **HMAC Secret**（创建或轮换密钥时显示一次，请妥善保存至服务端环境变量）

---

## 2. 认证方式（二选一）

- **方式 1（推荐）HMAC-SHA256 签名**：
  ```text
  x-product-webhook-signature: sha256=<hex(HMAC_SHA256(webhookSecret, rawRequestBody))>
  ```
- **方式 2 Bearer/Header Token**：
  ```text
  x-product-webhook-token: <webhookToken>
  ```

---

## 3. 连通测试与幂等合并规则

- **连通测试**：`GET /ping`（携带任意一种认证头），成功返回 `{ "ok": true, "protocolVersion": 1, ... }`。
- **幂等去重**：可选传入 `submissionId`（1–120 字符，如 `airumo-2026-12-25-web`）。24 小时内重复提交相同 `submissionId` 直接返回 `{ "ok": true, "deduplicated": true, ... }`，不会重复记账。
- **同日多任务自动合并（重要）**：
  - 同一 `snapshotDate`（格式 `YYYY-MM-DD`）可由**多个任务分批推送**（例如任务 A 推官网流量与下载漏斗，任务 B 推注册/DAU/激活率）。
  - 平台对标量字段执行 `COALESCE` 合并：**本次未传或为 `null` 的字段会保留同日已有值，不会被清零覆盖**。
  - `customMetrics` 按键合并（保留未提及的旧键，更新传入的新键）。
  - `trafficSources` / `utmCampaigns` / `topPages` 仅在本次传入非空数组时更新对应明细。

---

## 4. 请求载荷字段说明

```json
{
  "submissionId": "myproduct-2026-12-25-daily-01",
  "snapshots": [
    {
      "snapshotDate": "2026-12-25",
      "visitors": 1662,
      "pageviews": 5893,
      "sessions": 4166,
      "downloadViews": 2985,
      "downloadClicks": 323,
      "contactSubmits": 0,
      "bounceRate": 86.1,
      "totalUsers": 557,
      "newRegistrations": 42,
      "firstActivated": 26,
      "activationRate7d": 64.2,
      "dau": 111,
      "wau": 218,
      "mau": 490,
      "retentionD1": 38.5,
      "retentionD7": 21.0,
      "retentionD30": 11.2,
      "trafficSources": [
        { "source": "direct", "sessions": 2100, "visitors": 820, "conversions": 0 },
        { "source": "www.google.com", "sessions": 640, "visitors": 390, "conversions": 0 }
      ],
      "utmCampaigns": [
        { "campaign": "xhs-coldstart-01", "source": "xiaohongshu", "medium": "social", "sessions": 180, "clicks": 36, "conversions": 9 }
      ],
      "topPages": [
        { "path": "/zh/download/", "pageviews": 3126, "visitors": 646 }
      ],
      "customMetrics": {
        "ai_connected_users": 276,
        "chat_active_users": 94,
        "collab_tasks_started": 161,
        "collab_tasks_completed": 45
      }
    }
  ]
}
```

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `snapshotDate` | `string` | 必填，`YYYY-MM-DD` | 统计日期 |
| `visitors` / `pageviews` / `sessions` | `integer` | 可选，`≥ 0` | 官网访客 UV / 浏览量 PV / 会话 |
| `downloadViews` / `downloadClicks` / `contactSubmits` | `integer` | 可选，`≥ 0` | 下载页浏览 / 下载点击 / 联系留资 |
| `bounceRate` | `number` | 可选，`0–100` | 跳出率（百分比） |
| `totalUsers` / `newRegistrations` / `firstActivated` | `integer` | 可选，`≥ 0` | 累计用户 / 当日新增注册 / 首次激活 |
| `activationRate7d` | `number` | 可选，`0–100` | 7 日激活率（百分比） |
| `dau` / `wau` / `mau` | `integer` | 可选，`≥ 0` | 日活 / 周活 / 月活 |
| `retentionD1` / `retentionD7` / `retentionD30` | `number` | 可选，`0–100` | 次日 / 7 日 / 30 日留存率（百分比） |
| `trafficSources` | `array` | 可选，≤ 50 项 | 来源明细 `{ source, sessions, visitors?, conversions? }` |
| `utmCampaigns` | `array` | 可选，≤ 50 项 | UTM 活动明细 `{ campaign, source?, medium?, sessions, clicks?, conversions? }` |
| `topPages` | `array` | 可选，≤ 50 项 | 热门页面 `{ path, pageviews, visitors? }` |
| `customMetrics` | `object` | 可选，≤ 40 键 | 任意业务数值指标（值为数字） |

---

## 5. 示例：`curl` 快速验证

```bash
curl -X POST "<PLATFORM_ORIGIN>/api/webhooks/product-analytics/<SOURCE_ID>" \
  -H "Content-Type: application/json" \
  -H "x-product-webhook-token: <WEBHOOK_TOKEN>" \
  -d '{
    "submissionId": "smoke-2026-12-25",
    "snapshots": [
      {
        "snapshotDate": "2026-12-25",
        "visitors": 120,
        "downloadClicks": 24,
        "newRegistrations": 18,
        "dau": 64
      }
    ]
  }'
```

## 6. 示例：Node.js 每日定时推送（HMAC-SHA256 签名）

```js
import crypto from 'node:crypto';

export async function pushDailyAnalytics({ endpoint, webhookSecret, submissionId, snapshot }) {
  const body = JSON.stringify({ submissionId, snapshots: [snapshot] });
  const sig = crypto.createHmac('sha256', webhookSecret).update(body).digest('hex');

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-product-webhook-signature': `sha256=${sig}`,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(`Push failed: HTTP ${res.status} ${await res.text()}`);
  }
  return res.json();
}
```
