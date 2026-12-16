# Codex Status Lite｜用量与速度监控

在 Windows 版 Codex 顶栏查看生成速度、上下文和 Cockpit 额度。悬停看摘要，点击看统计和调用明细。也可以只用浏览器独立面板，不挂载桌面界面。

**[下载 Windows 版](https://github.com/HUBJG-j/codex-status-lite/releases/latest) · [安装与装配教程](INSTALL.md) · [第三方组件](THIRD_PARTY_NOTICES.md) · [反馈问题](https://github.com/HUBJG-j/codex-status-lite/issues)**

本项目是第三方适配器，未获 OpenAI、Google 或 Cockpit Tools 官方背书。它不会登录、切换账号或修改 API 池绑定，也不会修改 Codex 和 Cockpit 的安装文件。

## 快速安装

1. 准备 **Windows 10/11 x64**、[Node.js](https://nodejs.org/zh-cn/download) **24.2+** 和 [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools/releases)。在 Cockpit 确认能看到自己的 Codex 账号与额度。桌面顶栏还需使用 Cockpit 已启用的桌面集成启动 [Codex](https://openai.com/codex/)。
2. 在 [Release](https://github.com/HUBJG-j/codex-status-lite/releases/latest) 的 **Assets** 中下载 `codex-status-lite-v2.8.2-windows.zip`，完整解压到可写目录。不要直接在压缩包内运行。
3. 双击 **`Install.cmd`**，读完提示按 `Y`。它会装配界面、执行自检、安装到当前用户目录并设置登录自启。不需要 Git、Python、npm install 或 Antigravity。
4. 找到 Codex 顶栏的速度胶囊。看不到时，运行安装目录里的 `Monitor Status.vbs`；或者打开 `Open Monitor.vbs` 独立查看。

首次装配会从 [Usage Monitor v1.6.4](https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/tag/v1.6.4) 下载经过固定 SHA-256 校验的界面包。也可把原版 `usage-monitor.zip` 放在 `Install.cmd` 旁边离线装配。**不用安装上游插件，也不依赖任何私有仓库。**

### 只想试用，不要自启？

在解压目录打开 PowerShell：

```powershell
node setup.mjs --check
node standalone.mjs
```

第一行准备界面并验证临时安装副本，第二行打开独立面板。两步都不注册登录自启。要改成桌面版，执行 `node setup.mjs --install`。

## 监控面板

| 入口 | 可以查看或操作 |
| --- | --- |
| 顶栏胶囊 | 输出速度、首响应耗时、上下文比例；悬停显示摘要，单击打开面板，右键进入账号页 |
| 实时监控 | 本轮输入、缓存、输出、速度和可用的费用估算，展开查看 API 池成员 |
| 用量统计 | 今天、24 小时、7/14/30 天、全部或自定义时段；按模型、项目、会话查看 |
| 调用明细 | 按轮或按步检查用量、耗时和缓存命中率 |
| 控制中心 | 调整字体、主题、卡片与字段，查看不同账号的额度历史 |
| 输入框「额度与用量」 | 仅在 Cockpit 已提供此菜单时，合并重复的同套餐项，显示剩余合计和占池比例 |

**如何读额度？** 直连账号会置顶。API 模式下，池内成员只出现在可展开的「API 额度池」中，池外账号独立显示。每个完整账号计 100%，例如 10 个账号合计剩余 370%，就是总容量的 37%。这不是单个账号突破了上限。

- 有额度的账号在前，耗尽账号按恢复时间从近到远排列；两档都耗尽时取较晚的重置点。暂停、信息不全的账号单独标记。排序不影响 Cockpit 路由。
- 5 小时、周额度分别着色：**红色**为已用尽，**橙色**为剩余大于 0 且不超过 30%。池总量按容量占比判断。
- 「本会话最近」是最近一次成功 API 请求使用的账号，不预测下一轮。冷却等汇总来自 Cockpit 窗口；无法读取时注明缓存合计。

## 数据与隐私

- 监控器通过 Cockpit CLI 读取账号、绑定与额度，通过本机只读 SQLite 查询历史和调用数据；本地 Codex 会话日志补充上下文与近期调用。它不要求提供 API Key。桌面集成需要访问本机 Codex 页面，不要把调试接口暴露到外网。
- 默认约 2 秒更新面板、15 秒重读额度缓存；检测到缓存变化、API 请求或重置时间时提前重读。**确认切换账号时，主监控可调用 Cockpit 联网刷新相关账号。** 30 秒内有效结果优先复用，60 秒内同一账号去重，失败后暂停额外查询 5 分钟。普通 A → B 最多分别刷新 A、B 一次，不刷新全池。独立面板、桌宠与普通面板刷新不重复发起该查询。
- 用量统计合并同一台电脑上已收录的调用并去重，不等同于某一订阅的账单。价格只计有记录的部分；没有可靠数据时显示「—」。直连速度可能包含首字等待。
- 面板含邮箱、对话标题和用量信息。分享前使用「隐藏邮箱」，并另行遮挡会话标题。不要公开个人配置、原始会话、日志或数据库。

## 维护

[完整教程](INSTALL.md) 包含安装包校验、离线装配、前置条件、桌面连接、龙娘桌宠、更新、卸载、回退和常见错误。仓库保留 `private: true` 以避免误发 npm；这与 GitHub 仓库可见性无关。

界面基于 [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor/tree/v1.6.4) 的 GPL-3.0-only 版本，使用本地适配层接入 Codex 数据。详见 [第三方说明](THIRD_PARTY_NOTICES.md)。
