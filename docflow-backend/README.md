# 底稿智传预演后端

Node.js 24、内置 SQLite、磁盘文件和 yazl 打包。用于本机前后端联调，HTTP 路由与同级前端配套。Java、MyBatis 和 MySQL 正式实现由团队后端对接。SQLite 用 JSON 行存业务元数据和事务状态，正式版本需要依总册落实关系表、外键、索引、存储配额与备份。

```powershell
npm.cmd ci
npm.cmd start
npm.cmd test
```

默认仅绑定 127.0.0.1:8080。预演账号 `sponsor_a`、`sponsor_b`、`reviewer`，共同密码 `demo123`。使用合成数据。

|变量|默认与用途|
|---|---|
|DOCFLOW_PORT|8080|
|DOCFLOW_DATA|后端目录下 data，指定其他目录可隔离一轮测试|
|DOCFLOW_ORIGIN|默认按收到的 Host 校验 HTTP Origin；代理 HTTPS 时设为浏览器真实入口|
|DOCFLOW_TRUST_LOCAL_PROXY|默认关闭；1 时信任本机的 X-Real-IP|
|DOCFLOW_CALENDAR|可选 JSON 路径，键为 YYYY-MM-DD，true 是工作日，false 是假日。创建项目与推进阶段时固定规则副本|
|DOCFLOW_CLOCK_OFFSET_MS|独立测试目录的时钟偏移毫秒，默认 0|
|DOCFLOW_MAINTENANCE_MS|到期结算和清理扫描间隔，默认 10000 ms|
|DOCFLOW_TEST_LARGE|1 时自动化额外跑 2 GiB 实际上传和下载|

前端启动、DevTools、双机替换与测试步骤见[本地联调与验收手册](../05_本地联调与验收手册.md)。预演环境以单进程为前提，同一个数据目录只由一个后端进程打开。长时故障恢复、磁盘配额和跨环境完整验收仍需继续执行。
