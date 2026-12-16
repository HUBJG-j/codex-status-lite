# Codex Status Lite v2.8.2 · Windows 公开发行版

在 Codex Desktop 顶栏查看生成速度、上下文和配额，或直接使用独立浏览器面板。支持 Cockpit 多账号额度池、近 24 小时及多日用量统计、调用明细、输入框二级菜单修复，以及可选的龙娘桌宠联动。

### 下载与安装

1. 安装 **Windows 10/11 x64** 上的 [Node.js 24.2+](https://nodejs.org/zh-cn/download) 与 [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools/releases/tag/v1.6.2)，在 Cockpit 内确认已有 Codex 额度。
2. 在下方 **Assets** 下载 **`codex-status-lite-v2.8.2-windows.zip`** 和 `SHA256SUMS.txt`。完整解压，双击 `Install.cmd`，确认后安装。不要选 GitHub 自动生成的源码包做校验。
3. 从已启用桌面集成的 Cockpit 启动 Codex。若只想试用，不安装自启，可在解压目录依次运行 `node setup.mjs --check` 和 `node standalone.mjs`。

首次装配会下载并校验 [Usage Monitor v1.6.4](https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/tag/v1.6.4) 的指定资源。离线时把上游发布资产 `usage-monitor.zip` 放在 `Install.cmd` 旁。**无需安装 Antigravity、Git、Python 或 npm 依赖。**

### 本版变化

- 修复 Windows 中文代码页下双击安装时确认键可能失效的问题。命令行安装方式不变。
- 新增在线、离线装配入口，解决其他电脑缺少特定前端副本的问题。
- 同一套餐在输入框额度菜单只显示一行，同时列出剩余合计和占池比例。
- 额度池按可用性和恢复时间排列；红色代表用尽，橙色代表余量偏低。
- 桌面入口丢失时尝试重挂，另外提供独立面板及连接状态检查。

主程序会在当前用户下注册登录自启。不会切换账号；确认账号切换后，可能通过 Cockpit 为相关账号联网更新额度。已知限制：只面向 Windows；桌面挂载依赖 Cockpit 的本地集成；未记录的价格和耗时不做推算。龙娘适配需另行安装。

[完整装配、排错与卸载教程](https://github.com/HUBJG-j/codex-status-lite/blob/v2.8.2/INSTALL.md) · [第三方组件](https://github.com/HUBJG-j/codex-status-lite/blob/v2.8.2/THIRD_PARTY_NOTICES.md)
