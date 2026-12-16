# Codex 用量与速度监控 2.4.0

- 复用本机 usage-monitor 1.6.4 前端；顶栏胶囊可悬停、点击或右键。四个视图提供监控、用量、调用和显示设置。
- 直连顶置当前账号；API 顶置额度池，绑定成员在二级列表，池外账号单列。CLI 提供绑定/暂停/额度，窗口可读时采用 Cockpit 的池级额度与健康计数；不可读时注明缓存合计。
- 只读查询 Cockpit 历史与 API 调用，按会话去重。Codex 日志仅补会话上下文和最近调用。无首响应、价格或配额数据时不猜测。未实现切号或凭据管理。
- 升级恢复：按当前 Codex 进程重新识别页面、重挂与位置回退；Cockpit CLI 自动重定位，读取失败明确提示，内存快照最多保留 5 分钟。Open Monitor.vbs 为独立查看入口，Monitor Status.vbs 显示运行状态。
- 龙娘按本机聚合快照显示 API 池合计及归一化条，直连沿用原插件。缓存、请求记录及重置时间触发本地同步。直连切入后用新账号快照过渡。桌宠安装与独立回滚见 install-dragon.mjs。
- 主进程识别直连和同一会话的 API 成员切换；仅在切入账号缺少新鲜结果时请求 Cockpit 单账号刷新，去重并在失败后暂停。不会切号或改变定时策略。
- node test.mjs（含 update-test.mjs、dragon-test.mjs、switch-test.mjs）；node smoke.mjs 使用匿名样例；node verify-live.mjs 对照已安装的桌面和 Cockpit，不打印身份。部署及恢复见 README.md。
- 仅提交适配器。原版前端、备份、用户配置、实际账号、日志和验证图不入库。
