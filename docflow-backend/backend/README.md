# 底稿智传后端

开发环境使用 JDK 21、Spring Boot 3.5、MyBatis 和项目自带的 Maven Wrapper。MySQL 数据库通过项目根目录的 Docker Compose 启动。

## 启动与验证

在项目根目录执行以下命令。

```powershell
docker compose up -d --wait
Set-Location backend
.\mvnw.cmd verify
.\mvnw.cmd spring-boot:run
```

在另一个终端确认后端和数据库的健康状态。

```powershell
curl.exe --fail http://localhost:8080/api/v1/health
curl.exe --fail http://localhost:8088/api/v1/health
```

两条请求均应返回 `UP`，`components.db.status` 为 `UP`。8080 是后端直连端口，8088 是 Nginx 的同源联调入口。

后端从项目根目录的 `.env` 读取 `MYSQL_DATABASE`、`MYSQL_USER`、`MYSQL_PASSWORD` 和 `MYSQL_PORT`。默认连接 Windows 本机的 MySQL 映射端口。

## 数据库结构

应用启动时由 Flyway 执行 [数据库迁移](src/main/resources/db/migration/)。在 Navicat 的 `docflow` 库中可查看业务表和 `flyway_schema_history`。后续变更通过新增版本迁移文件交付。

| 模块 | 数据表 |
|---|---|
| 机构和账号 | `organization`、`app_user` |
| 项目、工作日和上传窗口 | `project`、`project_phase`、`calendar_version`、`workday_override`、`window_grant` |
| 上传和文件 | `upload_task`、`upload_chunk`、`file_record` |
| 审核批注和回复 | `file_annotation`（Flyway V5） |
| 自动提交 | `window_close_batch`、`window_submit_candidate` |
| 下载、审计和幂等 | `download_task`、`download_item`、`audit_log`、`idempotency_record` |

创建项目时，在同一事务内写入项目及首期，然后设置 `current_phase_id`。数据库时间按 UTC 存储，计算工作日时按 Asia/Shanghai 取本地日期。分片长度和序号上限以任务信息校验。自动提交候选按窗口持久化，业务写入时用审计去重键防止记录重复。

基础接口见 [OpenAPI 契约](../docs/openapi.yaml)。[1217 联调契约](../../docflow-frontend-1217/docflow-frontend/docs/openapi.yaml) 另包含批注和下载权限字段。

## 复核批注

`GET /api/v1/files/{fileId}/annotations` 查询同一逻辑底稿的批注及回复。审核员可见已提交版本，保荐机构只可见本机构的已打回版本。回复和状态变更使用批注原版本的 `fileId`。

向同一路径 `POST` 时携带 `X-CSRF-Token` 和 `Idempotency-Key`。成功后返回完整批注和回复列表，并记录业务审计。

| 操作 | JSON 字段 | 权限 |
|---|---|---|
| 新增批注 | `page` 从 1 起，`text` 最多 1000 字。可附 `quote`（最多 500 字）和相对页宽、页高的 `x`、`y`（0 至 1） | 审核员，当前提交版 |
| 回复未处理批注 | `parentId`、`text` | 审核员或有权查看该打回版的保荐机构 |
| 处理或重新打开 | `parentId`、`resolved` | 审核员 |

## 登录和项目联调

浏览器通过 Nginx 同源入口 `http://localhost:8088` 请求以下路径。

| 方法与路径 | 用途 |
|---|---|
| `POST /api/v1/auth/login` | 提交 `username` 和 `password`，随响应设置 `DOCFLOW_SESSION` Cookie 并返回 `X-CSRF-Token` |
| `GET /api/v1/auth/me` | 页面刷新后恢复用户信息和 CSRF 令牌 |
| `GET /api/v1/projects` | 外部账号查看本机构项目，内部账号查看全部项目 |
| `GET /api/v1/projects/{projectId}` | 查看项目及当前上传窗口 |
| `GET /api/v1/projects/{projectId}/files` | 查看未软删的项目文件记录 |
| `POST /api/v1/auth/logout` | 附带 `X-CSRF-Token` 注销会话 |

登录请求的 `Origin` 必须与入口一致。浏览器发同源请求时会携带该请求头，命令行联调可显式设为 `http://localhost:8088`。前端应读取响应头 `X-CSRF-Token`，在退出时原样传回。Cookie 由浏览器管理。通过 HTTPS 反向代理部署时，将 `DOCFLOW_PUBLIC_ORIGIN` 设置为外部 HTTPS 源，并将 `SERVER_SERVLET_SESSION_COOKIE_SECURE` 设置为 `true`。

本地联调可在项目根目录的 `.env.local` 中设置下列密码，每个账号使用至少 16 字符的独立密码。激活 `local-demo` 时会创建缺失的演示账号和四个项目，已有演示数据继续使用。演示文件列表默认为空。

| 账号 | `.env.local` 中的密码字段 | 初始项目数 |
|---|---|---:|
| `demo-reviewer-a` | `DOCFLOW_DEMO_PASSWORD_A` | 2 |
| `demo-reviewer-b` | `DOCFLOW_DEMO_PASSWORD_B` | 2 |
| `demo-reviewer-internal` | `DOCFLOW_DEMO_PASSWORD_INTERNAL` | 4 |

在 `backend` 目录启动联调配置。

```powershell
.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=local-demo"
```

## 文件传输联调

外部账号在开放项目中调用 `POST /api/v1/uploads/init`，按任务返回的片长发送 `PUT /api/v1/uploads/{uploadId}/chunks/{index}`，再调用 `POST /api/v1/uploads/{uploadId}/complete`。轮询 `GET /api/v1/uploads/{uploadId}`，合并和摘要复验通过后，任务返回 `COMPLETED`，项目文件列表显示 `SAVED` 记录。

内部账号使用文件 ID 和版本调用 `POST /api/v1/downloads`。拿到 `downloadId` 后请求 `GET /api/v1/files/{fileId}/content?downloadId=...`。文件内容支持单区间 `Range` 和 `If-Range`。写请求沿用 Cookie 和 CSRF 令牌，上传初始化和下载会话创建另需幂等键。

从 `backend` 目录启动时，分片和完整文件默认放在 `backend/data`。可用 `DOCFLOW_STORAGE_ROOT` 指定存储目录。上传替换、定时提交、复验、审计、下载 ZIP 和在线预览的契约见联调文档。

### 复测断点续传

启用 `local-demo` 后，从项目根目录运行以下命令。脚本会在 `DEMO-A1` 上传 **8 MiB + 17 字节**的测试文件，中断尾片，重新登录并补传，再断开下载并按实际写入偏移续传，最后核对 SHA-256。

```powershell
py -3 backend/scripts/verify_transfer_resume.py
```

如需验证后端重启后的恢复，先执行 `--phase prepare --work-dir backend/target/resume-restart`。重启后端并确认健康检查通过后，将 `prepare` 改为 `resume`，沿用同一目录。每次新测试使用新的工作目录。脚本会在该目录保留测试样本、下载件和验收结果，成功上传的文件可在演示项目列表中查看。

## 日历、自动提交与存储保留

`DOCFLOW_WORKDAY_COUNT` 默认 20。新阶段使用当前生效的日历版本，以业务事件当天为第零天，最后一个工作日的次日 00:00（上海时区）截止。将节假日和调休写入新的 `calendar_version` 和 `workday_override` 版本，避免改写已使用的版本及已计算的截止时间。内置的 `weekdays-v1` 采用周一至周五规则。

```sql
INSERT INTO calendar_version (id, effective_at) VALUES ('workdays-2027-v1', '2026-12-20 16:00:00');
INSERT INTO workday_override (calendar_version, local_date, is_workday, reason)
VALUES ('workdays-2027-v1', '2027-01-01', FALSE, '示例节假日');
```

定时任务固化当前到期窗口的完整草稿，校验后自动提交，暂时性读写故障重试。过期或已终止任务的分片和过期 ZIP 由后台回收。文件记录和归档原件继续保留其内容引用。无引用的暂存文件或对象在七天宽限期后回收。

内网代理需要按部署拓扑配置 `DOCFLOW_TRUSTED_PROXY_REGEX`，使后端仅从匹配的代理读取 `X-Real-IP`。容器部署与 Nginx 配置参见 [部署说明](../deploy/README.md)。

## 后端回归

对隔离的演示环境运行以下脚本。脚本会添加测试项目、文件与审计记录。传输矩阵默认每组生成 2 GiB 文件，可用 `--size-mib` 缩小试运行样本，完整九组会产生约 36 GiB 分片和合并件。

```powershell
py -3 backend/scripts/verify_backend_workflow.py --origin http://127.0.0.1:8088
py -3 backend/scripts/verify_transfer_matrix.py --origin http://127.0.0.1:8088 --output backend/target/transfer-matrix.json
```
