# codex-status-lite

轻量、无依赖的 Codex Desktop 用量状态栏注入器（不依赖 Codex++）。

## 功能
- 从本机 `~/.codex/sessions/**.jsonl` 读取当前会话最新用量，通过本地 CDP 注入到 Codex 输入框下方。
- 显示：输出吞吐量（tok/s，最近一次模型调用输出 tokens ÷ 本轮生成耗时，含首字延迟）、缓存命中率、上下文占用（已用/窗口）、最近一轮输出 tokens。
- 无需修改 Codex 安装文件；Codex 更新后若 DOM 锚点变化可能需要更新。

## 前提（Cockpit 启动）
Cockpit Tools 默认会为 Codex 启动参数带上 `--remote-debugging-port=<port>`（本机实测为 12123，来自 Cockpit 的 Codex 界面注入功能）。daemon 会扫描 9229–9233 与 12123，并在找不到时从 `ChatGPT.exe` 主进程命令行读取实际 `--remote-debugging-port`。Cockpit 默认实例的「自定义启动参数」保持留空即可，不要重复写 `--remote-debugging-port`。

## 安装 / 卸载
```powershell
node install.mjs
node "$env:LOCALAPPDATA/Programs/CodexStatusLite/uninstall.mjs" --remove-files
```
安装后通过 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CodexStatusLite` 登录自启，日志在 `%LOCALAPPDATA%\CodexStatusLite\daemon.log`。

## 显示位置的 DOM 锚点
`[data-codex-composer-root]`（Codex Desktop 26.1212 实测），注入元素 id 为 `cx-lite-statusline`。

## 1.1 用量与速度监控（Node 24.2+）
点击状态栏展开或收起。5 小时、周额度为该对话最后上报的剩余百分比，过重置时间后显示 --，等待下一次上报。切换账号后请先发起新请求。标题匹配失败时使用最近活跃日志，不代表当前对话。速度图取日志尾部最近 12 个有效样本，均速为算术平均。运行 node test.mjs 检查计算。
