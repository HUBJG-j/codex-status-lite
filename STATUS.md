# Codex 用量与速度监控 2.8.1

- 公开装配：Install.cmd 或 node setup.mjs --check / --install；上游 v1.6.4 ZIP 校验、离线 --zip、打包白名单详见 INSTALL.md 和 build-release.mjs。
- 使用已校验的 usage-monitor 1.6.4 前端；顶栏胶囊可悬停、点击或右键。四个视图提供监控、用量、调用和显示设置。
- 直连顶置当前账号；API 顶置额度池，绑定成员按可用优先、耗尽后按恢复时间升序，池外账号单列。双窗口耗尽取较晚的重置点，不改变路由。CLI 提供绑定/暂停/额度，窗口可读时采用 Cockpit 的池级额度与健康计数；不可读时注明缓存合计。
- 输入框「额度与用量」的 Codex 额度表合并同套餐别名，显示合计及占池比例，跟随输入框和池健康数据更新。node composer-test.mjs 验证重绘、折叠、切换与还原。
- 单独判断 5 小时与周剩余：0% 红色，0–30%（不含 0）橙色；总池按容量比例着色。低额度仍参与可用排序。
- 只读查询 Cockpit 历史与 API 调用，按会话去重。Codex 日志仅补会话上下文和最近调用。无首响应、价格或配额数据时不猜测。未实现切号或凭据管理。
- 升级恢复：按当前 Codex 进程重新识别页面、重挂与位置回退；Cockpit CLI 自动重定位，读取失败明确提示，内存快照最多保留 5 分钟。Open Monitor.vbs 为独立查看入口，Monitor Status.vbs 显示运行状态。
- 龙娘按本机聚合快照显示 API 池合计及归一化条，直连沿用原插件。缓存、请求记录及重置时间触发本地同步。直连切入后用新账号快照过渡。桌宠安装与独立回滚见 install-dragon.mjs。
- 主进程识别直连和同一会话的 API 成员切换；按切入和切出账号各自的额度时间决定是否更新；同批去重，失败后暂停额外查询。不会切号或改变定时策略。
- node test.mjs（含 update-test.mjs、dragon-test.mjs、switch-test.mjs）；node smoke.mjs 使用匿名样例；node verify-live.mjs 对照已安装的桌面和 Cockpit，不打印身份。部署及恢复见 README.md。
- 仅提交适配器。原版前端、备份、用户配置、实际账号、日志和验证图不入库。
