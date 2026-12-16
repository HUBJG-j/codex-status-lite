# Codex 用量与速度监控 · 2.1

在 Codex Desktop 顶部挂载本机 Antigravity「用量与速度监控」1.6.4 的前端，使用 Cockpit Tools 的 Codex 数据。只读监控，不切换账号、不修改 API 绑定、不访问登录凭据，不修改 Codex 或 Antigravity 安装文件。

## 使用

- 悬停顶部速度胶囊查看摘要；点击打开原版实时监控、用量统计、调用明细、控制中心。右键胶囊或点击底部 Cockpit 入口直达账号与额度趋势。点左侧运行数量查看活跃会话。
- 在「可用额度」中，直连账号排第一；当前为 API 服务时，第一项是 **API 额度池**。点击该行展开或折叠绑定账号；池外账号单列，不重复显示。悬浮窗和控制中心的账号列表也采用这一分组。刷新保持展开状态，切换直连/API 模式时重新折叠。
- 额度池按套餐显示 5 小时、周剩余。每账号满额计 100%，数字可以大于 100%；条形长度按账号数量归一化。成员的进度条跟随原插件的「已用/剩余」设置。控制中心 → 结构 → 实时监控布局可以调整展示方式、重置时间和卡片。
- 「本会话最近」指 Cockpit 对所选会话最近一次成功 API 请求记录的账号，不预测下一次请求。成员状态取自绑定暂停标志和各自剩余额度。「冷却、异常、鉴权」等池级计数由 Cockpit 窗口提供，不把整个池的错误猜到某个账号。右下角可隐藏邮箱。
- 点击刷新只重读本机数据；上游额度更新由 Cockpit 负责。未获得的数据不伪造成 100% 剩余。若额度已过重置点，等 Cockpit 刷新该窗口。

## 数据来源与边界

- Cockpit CLI：account codex-status、account list codex、account quota codex、api-service members，均读取 JSON，不带强制联网刷新。成员按账号标识匹配，不按排序、邮箱或最近登录时间猜测。
- Cockpit 窗口：通过只读 UI Automation 提取「额度池」和「查看账号异常详情」的汇总数值，不点击、不切前台。窗口不可读或人数不一致时按 Cockpit 绑定成员的缓存合计，标明来源；不计入未绑定账号。只有部分窗口可用时提示不完整。
- 本地 Cockpit 用量、额度历史及 API 服务统计库以只读方式查询。已索引会话与成功的 API 记录按会话、时间及用量一对一去重。用量统计为全机合计，不是指定套餐的账单。首响应、生成耗时与估算费用来自 Cockpit 记录；历史无价格的请求不计费，金额不表示订阅实际扣款。
- 当前会话按 Codex 侧栏标识对应本机日志。直连时可由请求起止时间估算速度；最近调用与上下文窗口也可由日志补充，日志不用于猜测订阅额度。大日志初次读取末尾 8 MiB；未被 Cockpit 收录的旧步骤可能没有速度。面板仅展示监控相关功能，不移植 Antigravity 登录、切号、宿主修改或会话删除等操作。
- 约 2 秒更新面板、15 秒检查绑定与单账号配额。关闭窗口后守护进程会重新查找由 Cockpit 启动的 Codex。显示偏好仅保存在本机；仓库不含账号清单、原始日志、真实配置及截图。

## 安装、验证和恢复

Windows，Node.js 24.2+。使用已经启用本地桌面界面集成的 Cockpit Tools 启动 Codex。需要本机安装匹配校验值的 usage-monitor 1.6.4（含 Cockpit 面板集成）。安装器将原版界面资源和 GPLv3 许可固定到本地 reference，后续反重力升级不覆盖该副本。仓库只保存适配代码，不上传原插件包。可设置 COCKPIT_CLI 指定 Cockpit CLI 可执行文件，或 CODEX_MONITOR_REFERENCE 指定匹配的原版 sidecars/panel 目录。

在项目目录中执行：

    node test.mjs
    node install.mjs --check
    node install.mjs
    node verify-live.mjs

安装前自动备份，启动和登录自启使用隐藏窗口。verify-live.mjs 只读比较实际桌面面板与 Cockpit：账号集合、API 成员归属、无重复、排序、额度与原生状态；只打印汇总。若检查恰逢额度变化，在面板刷新后复核。可选的 node smoke.mjs 用匿名样例测试亮暗主题、展开、刷新、隐私、时间范围和直连模式，需要本机 Chrome 与 playwright-core，可通过 PLAYWRIGHT_CORE 指定包目录；DARK=1 测暗色。

恢复时指定安装器输出的本地备份目录，先在临时副本上检查，再执行恢复：

    node install.mjs --check-restore "<备份目录>"
    node install.mjs --restore "<同一备份目录>"

回退至 1.x 时，重启 Codex 可立即清除旧面板。停用自启可在已安装目录运行 node uninstall.mjs。
