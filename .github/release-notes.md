### 新增

- 新增饼干刷新链路的持久化日志：在页面跳转/刷新后仍可回溯，用于排查「未应用饼干」等问题

### 诊断命令

在任意 nmbxd 页面按 F12 打开控制台后执行：

- `__xdexCookieLog()` — 打印全部日志（每行单条 JSON，可 Ctrl+A 复制）
- `__xdexCookieLog(false)` — 返回数组（可用 `copy(__xdexCookieLog(false))` 复制为对象）
- `__xdexCookieLogCount()` — 查看当前条数
- `__xdexCookieLogStatus()` — 查看持久化开关与条数
- `__xdexCookieLogDisable()` — 关闭持久化并清空已存日志
- `__xdexCookieLogEnable()` — 重新开启持久化

> 日志默认开启（上限 1000 条），只输出到控制台与本地 GM 存储，不写入站点数据，
> 且**不会**随数据导入导出或 WebDAV 同步传播。
> 浏览器扩展需重新加载扩展后生效；油猴脚本刷新页面即可。

### 修复

- 修复登录失效时「发送身份与下拉框显示不一致」的问题：站点饼干列表读不到时不再误判为饼干已删除，改为保留会话中的身份并在下拉框标注「当前会话身份·列表不可用」，同时提示登录失效
- 修复站点「必须登入领取饼干后才可以访问」页面被误判为饼干未应用的问题（原先会扫描整页正文，被侧边栏文案误触发）

**Full Changelog**: https://github.com/SayaGoodBye/nmbxd-EX/compare/v4.6.0...v4.6.1
