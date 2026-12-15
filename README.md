# codex-status-lite

轻量、无依赖的 Codex Desktop 用量状态栏注入器（不依赖 Codex++）。

## 功能
- 从本机 `~/.codex/sessions/**.jsonl` 读取当前会话最新用量，通过本地 CDP（9229）注入到 Codex 输入框下方。
- 显示：输出吞吐量（tok/s，最近一次模型调用输出 tokens ÷ 本轮生成耗时，含首字延迟）、缓存命中率、上下文占用（已用/窗口）、最近一轮输出 tokens。
- 无需修改 Codex 安装文件；Codex 更新后若 DOM 锚点变化可能需要更新。

## 前提（Cockpit 启动）
Cockpit Tools 默认实例的「自定义启动参数」需加入：
`--remote-debugging-port=9229 --remote-allow-origins=http://127.0.0.1:9229`
（本次已在本机 Cockpit 的默认实例里保存。）

## 安装 / 卸载
```powershell
node install.mjs
node "$env:LOCALAPPDATA/Programs/CodexStatusLite/uninstall.mjs" --remove-files
```
安装后通过 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CodexStatusLite` 登录自启，日志在 `%LOCALAPPDATA%\CodexStatusLite\daemon.log`。

## 显示位置的 DOM 锚点
`[data-codex-composer-root]`（Codex Desktop 26.1212 实测），注入元素 id 为 `cx-lite-statusline`。
