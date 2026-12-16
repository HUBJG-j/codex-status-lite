# Windows 装配与安装教程 · v2.8.2

[项目首页](README.md) · [下载本版](https://github.com/HUBJG-j/codex-status-lite/releases/tag/v2.8.2)

## 1. 准备环境

| 组件 | 要求 | 检查方法 |
| --- | --- | --- |
| Windows | 面向 Windows 10/11 x64；在 Windows 11 x64 验证 | 运行 `winver` |
| [Node.js](https://nodejs.org/zh-cn/download) | 24.2+，建议 24.x；测试版本 24.20.0 | 新开 PowerShell，运行 `node -v` 与 `where.exe node` |
| [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools/releases/tag/v1.6.2) | 需要支持 Codex 账号、额度和 API 成员的 CLI；测试版本 1.6.2 | 在 Cockpit 的 Codex 页确认能看到自己的账号与配额 |
| Codex Desktop | 顶栏模式需要；独立模式无需打开 Codex | 从已开启桌面集成的 Cockpit 启动 |
| Windows 组件 | Windows PowerShell、Windows Script Host；在线下载需要 curl.exe | `Get-Command powershell.exe,wscript.exe,curl.exe` |
| [上游界面](https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/tag/v1.6.4) | 固定 Usage Monitor v1.6.4 | 自动准备或指定原版 ZIP，无需安装 Antigravity |

主程序无需 Git、Python、npm install 或 .NET。仅可选的龙娘桌宠适配依赖 .NET 等组件。

## 2. 下载与校验

打开 [Release](https://github.com/HUBJG-j/codex-status-lite/releases/tag/v2.8.2)，在 **Assets** 下载：

- `codex-status-lite-v2.8.2-windows.zip`：可安装的 Windows 发布包。
- `SHA256SUMS.txt`：上述 ZIP 的校验值。GitHub 自动生成的 `Source code` 是源码归档，哈希不同。

在下载目录打开 PowerShell：

```powershell
$zip = '.\codex-status-lite-v2.8.2-windows.zip'
$expected = ((Get-Content .\SHA256SUMS.txt -Raw).Trim() -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $expected) {
    throw '校验不一致，请重新下载'
}
Expand-Archive -LiteralPath $zip -DestinationPath .\codex-monitor
Set-Location .\codex-monitor\codex-status-lite-v2.8.2-windows
```

也可以右键 ZIP 选「全部解压」。进入包含 `Install.cmd`、`setup.mjs` 和 `package.json` 的可写目录。下文命令都在这里执行。不要直接在压缩包里运行。

## 3. 选一种装配方式

### A. 标准安装

双击 `Install.cmd`，读完提示按 `Y`，或运行：

```powershell
node setup.mjs --install
```

安装器依次准备界面、执行自检、复制到当前用户程序目录、设置登录自启并在后台启动。不会替你登录、切换账号或开启 API 服务。

### B. 离线装配

从 [Usage Monitor v1.6.4](https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/tag/v1.6.4) 的 Assets 下载 **`usage-monitor.zip`**。不要选 Source code，不要解压或重新打包。

将它放在 `Install.cmd` 旁边后双击安装，或者手动指定原版包：

```powershell
node setup.mjs --check --zip ".\usage-monitor.zip"
node setup.mjs --install --zip ".\usage-monitor.zip"
```

原版上游 ZIP 的 SHA-256：`f657e0b3fe3e8500d0457b514786ea03a03bd5fce51d0744d4e4f8a4a9a2f31e`。

装配器校验上游 ZIP，只取 `app.js`、`styles.css` 和 `LICENSE`，应用 `ui-delta.json` 后重新校验，成品放在解压目录的 `reference` 子目录。不会运行上游安装程序。离线装配不代表运行期间的所有额度查询均不联网。

### C. 只试用，不设置自启

```powershell
node setup.mjs --check
node standalone.mjs
```

也可使用 B 的 `--zip` 参数。检查过程会准备界面和临时安装副本，不替换已有安装或修改登录自启。独立面板只监听本机随机回环端口；关闭浏览器标签后约 3 分钟无请求即退出。不要转发临时地址。

## 4. 检查是否成功

1. 在 Cockpit 中查看现有 Codex 账号及配额。若使用 API 模式，确认已有绑定成员。监控器不创建或修改绑定。
2. 通过 Cockpit 启动 Codex。如果原先从普通快捷方式启动，可保存工作后退出，再通过 Cockpit 打开。无需手动开放端口。
3. 运行 `node status.mjs`。看到「已连接 Codex」后，在顶部寻找速度胶囊。宿主布局变化时，入口可能在输入框上方或窗口角落。
4. 悬停看摘要，单击打开，右键进账号详情。点「API 额度池」查看成员。只有 Cockpit 提供输入框「额度与用量」时才适配该菜单。
5. 可选：`node verify-live.mjs` 比较桌面和 Cockpit 的成员归属、额度和显示顺序。刚切换账号时如有差异，待同步后再检查。

用下面的命令打开安装目录：

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'Programs\CodexStatusLite'
Invoke-Item -LiteralPath $dir
```

| 文件 | 用途 |
| --- | --- |
| `launch.vbs` | 手动启动后台监控 |
| `Monitor Status.vbs` | 查看连接状态与最近检查时间 |
| `Open Monitor.vbs` | 打开浏览器独立面板 |
| `%LOCALAPPDATA%\CodexStatusLite\health.json` | 诊断摘要，含状态和数量，不含邮箱与会话内容 |
| `%LOCALAPPDATA%\CodexStatusLite\before-v2-*` | 更新前的程序备份；首次安装没有旧版备份 |

## 5. 常见问题

**下载超时 / SHA-256 不匹配**：改用 B。确认是上游 v1.6.4 原版发布资产，而非网页或源码包。如已有损坏的 `reference`，换一个空目录重新解压，不要跳过校验。

**找不到 node、node:sqlite 或 import.meta.main**：更新 Node.js 并新开终端。用 `where.exe node` 排查旧版本是否优先。[Node.js 版本要求](https://nodejs.org/api/esm.html#importmetamain)

**找不到 Cockpit CLI**：先启动 Cockpit。非标准目录可在当前 PowerShell 窗口指定本机 CLI 后试用：

```powershell
$env:COCKPIT_CLI = Read-Host '输入 cockpit-cli-bundled.exe 完整路径，不带引号'
if (-not (Test-Path -LiteralPath $env:COCKPIT_CLI -PathType Leaf)) { throw '找不到 CLI' }
node standalone.mjs
```

该变量只影响当前终端及子进程。若登录自启也需要，请在当前用户环境变量设置同名变量并重新登录。此处不应填写 API Key。

**等待 Codex / 没有胶囊**：检查 Cockpit 的桌面集成及启动方式。如果电脑策略不允许集成，可用独立面板。不要关闭安全软件或开放外网调试端口。宿主接口完全改变时可能需要适配新版本。

**有些速度、成本或额度显示「—」**：缺少首响应、价格、窗口记录时不会猜测。重置后需要等 Cockpit 更新。切换账号后的查询策略见 [首页](README.md)。

## 6. 可选：龙娘桌宠

需要已安装的 [Codex Dragon Pet](https://github.com/778262/codex-dragon-pet) 兼容构建、.NET 9 Windows Desktop Runtime、PowerShell 7、本地 NuGet 缓存中的 Mono.Cecil 0.11.4 和已运行的主监控。

这一步会备份并修改本地桌宠脚本与显示程序集，必要时重启桌宠。版本校验不匹配时请停止。若找不到 PowerShell 7，可先把 `PET_PWSH` 设置为 `pwsh.exe` 完整路径。

```powershell
node install-dragon.mjs --check
node install-dragon.mjs --apply
```

API 模式显示池合计，进度条按总容量计算，倒计时为下一次成员重置。已装早期 2.3 适配器时可用 `node install-dragon.mjs --update-helper`。若更新过助手，完整回退前需先用 `--restore-helper` 和对应备份回退助手。

## 7. 更新、回退与卸载

更新时在新目录解压并重新安装。安装器会打印 `Backup:` 路径。回退只使用自己的备份目录：

```powershell
$backup = Read-Host '输入安装器输出的完整 Backup 路径，不带引号'
node install.mjs --check-restore "$backup"
if ($LASTEXITCODE -eq 0) { node install.mjs --restore "$backup" }
```

如需同时恢复龙娘，先用其 `Original files:` 目录，分别执行 `node install-dragon.mjs --check-restore "<龙娘备份目录>"` 和 `node install-dragon.mjs --restore "<同一龙娘备份目录>"`。

停止当前监控、取消登录自启并保留文件：`node uninstall.mjs`。

同时删除安装目录：`node uninstall.mjs --remove-files`。不会删除 Cockpit、Codex、解压目录或历史备份。界面残留会在连接过期或重启 Codex 后消失。
