# dofwd 渠道数据同步助手（Chrome 扩展 · Manifest V3）

零打包依赖、纯原生 ES Modules 的轻量浏览器扩展，用于在**你的本机 Chrome** 中只读采集已登录创作者后台数据，并安全推送至 `dofwd-company`（协议 v1，`REQ-035`）。

## 安全承诺
- **不申请 `cookies` 权限**：从 Manifest 权限层保证 Cookie 与登录态永不离开你的电脑。
- **纯只读采集**：绝不执行发布、点赞、评论、关注、私信等写操作，不绕过验证码或风控。
- **失败即中止**：遇未登录、滑块风控或页面改版时立刻停止并提示错误，绝不把 `0` 覆盖到历史数据。

## 支持平台
- **小红书**（`creator.xiaohongshu.com`）：纯读已渲染 `.note-card` 笔记数据 + 30 天粉丝趋势回填
- **抖音**（`creator.douyin.com`）：从 `__reactFiber` 读取作品统计 + 当前粉丝数
- **哔哩哔哩**（`member.bilibili.com`）：同源分页读取稿件统计 + 90 天粉丝趋势回填
- **X**（`x.com`）：读取个人主页公开粉丝数（免付费 API）
- **微信公众号**（`mp.weixin.qq.com`）：读取已登录后台首页总用户数与近期已发图文基础指标

## 3 步安装与使用
1. 打开 Chrome 访问 `chrome://extensions`，开启右上角 **开发者模式**，点击 **加载已解压的扩展程序**，选择本目录：`dofwd-company/extensions/channel-sync`。
2. 在 `dofwd-company` →「渠道与数据」→ 打开对应账号的「录入 / 同步」→「自动同步（高级）→ Webhook / 浏览器插件同步」→ 点击 **生成 / 重置 Webhook 密钥** → 点击 **复制插件配置**。
3. 在本机 Chrome 先登录对应创作者后台，然后点击浏览器工具栏的插件图标，粘贴刚复制的配置 JSON 并点击 **校验并绑定**，即可点击 **立即同步**（也可开启 6 / 12 / 24 小时低频自动同步）。

## 局域网跨电脑使用（无需 SSH）
1. 在运行 `dofwd-company` 的主机上改用 `pnpm dev:lan` 启动（Web 会监听 `0.0.0.0:5190`，API 仍仅绑定本机回环并由 Vite 代理）；若开启了系统防火墙，请允许 `node` 接收传入连接。
2. 将本目录 `dofwd-company/extensions/channel-sync` 拷贝到登录创作者账号的另一台电脑，在 `chrome://extensions` 中加载。
3. 在那台电脑浏览器打开 `http://<主机局域网IP>:5190`，生成并复制插件配置 JSON，粘贴到插件弹窗后点击 **校验并绑定**，在弹出的一次性站点权限提示中点击 **允许**（授予 `http://<主机局域网IP>/*`）。

## 单元测试
```bash
node --test dofwd-company/extensions/channel-sync/tests/extension.test.mjs
```

## 开源归属
各平台只读采数思路与防御性校验参考了 [CzzzzzzJ/mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)（MIT 协议），详见 [LICENSE-THIRD-PARTY.md](LICENSE-THIRD-PARTY.md)。
