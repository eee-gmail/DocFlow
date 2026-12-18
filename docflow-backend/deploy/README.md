# 底稿智传部署

## 本地开发

首次启动时从根目录的 `.env.example` 创建 `.env`，填写 MySQL 开发账号及 root 密码。用 `.env.local.example` 创建 `.env.local` 并填写三个独立演示密码，每个至少 16 字符。已有环境沿用当前配置。

在 Docker Desktop 的 Linux 容器模式下，从项目根目录执行。

```powershell
docker compose config --quiet
docker compose up -d --wait
Set-Location backend
.\mvnw.cmd verify
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=local-demo"
```

本地入口为 http://127.0.0.1:8088 。从 docflow-backend 目录执行 `npm.cmd --prefix ../docflow-frontend run build` 生成静态页面，再启动 Compose。Nginx 读取 ../docflow-frontend/dist，转发 /api/v1/ 到本机 8080。Vite 开发入口 4173 独立运行。前端代码更新后重新构建才能在 8088 生效。健康检查使用 /api/v1/health。

## 容器同源部署

前端构建产物使用 `DOCFLOW_FRONTEND_DIST` 指定，默认为 `../docflow-frontend/dist`。容器部署运行独立端口，仅对本机开放。使用下面的配置组合启动 MySQL、后端和 Nginx。

```powershell
docker compose -f compose.yaml -f compose.deploy.yaml config --quiet
docker compose -f compose.yaml -f compose.deploy.yaml up -d --build
docker compose -f compose.yaml -f compose.deploy.yaml exec -T nginx nginx -t
curl.exe --fail http://localhost:8088/api/v1/health
```

后端自动执行 Flyway。数据库及后端文件分别使用命名卷。容器默认使用正式配置，项目由内部账号创建。复用现有数据前将数据库与底稿目录作为同一批次备份。假如需用当前本机业务数据，通过已备份的副本导入卷，并一并恢复底稿文件。用于演示的全新容器环境可启用 `local-demo`，从 `.env.local` 读取三个演示密码。

```powershell
$env:DOCFLOW_BACKEND_PROFILE = 'local-demo'
docker compose --env-file .env --env-file .env.local -f compose.yaml -f compose.deploy.yaml up -d --build
Remove-Item Env:DOCFLOW_BACKEND_PROFILE
```

正式入口应配置 HTTPS，并设置 `DOCFLOW_PUBLIC_ORIGIN` 为用户实际访问的 HTTPS 源、`DOCFLOW_SECURE_COOKIE=true`。容器配置只信任代理网络上的 Nginx 固定地址读取来源头。如果本机已占用示例子网，在 Compose 中同时调整子网、Nginx 地址与后端的信任规则。

## 传输参数对照

| 项目 | 部署配置 | 验收点 |
| --- | --- | --- |
| 请求体 | 分片路由 12 MiB，普通 API 1 MiB，应用校验实际分片长度与摘要 | 对照默认 1 MiB 配置时 8 MiB 分片的 `413` 与正常配置下的 `204` |
| 请求缓冲 | 分片使用 HTTP/1.1 且关闭代理请求缓冲 | 开关对照首个上游字节到达时间和代理临时目录占用 |
| 响应缓冲 | 内容和归档接口关闭代理响应缓冲、压缩及缓存 | 限速下载时检查代理临时文件、内容长度及缓存头 |
| 超时 | 分片的请求体、读和写空闲上限为 90 秒，内容读写为 120 秒 | 分别模拟响应头前停顿及流式传输中停顿，记录 `504`、断线和续传 |
| Range | 透传 `Range`、`If-Range`，文件响应使用 `private, no-store` | 验证 `206`、越界 `416`、旧 ETag 回退 `200` 及完整文件摘要 |

`DOCFLOW_MAX_CHUNK_WRITES` 默认允许 16 个并发分片写入。后端以 `429` 及 `Retry-After` 告知客户端等待。生成 ZIP 的输入总字节上限通过 `DOCFLOW_ZIP_MAX_BYTES` 配置。
