# 底稿智传前端

React、TypeScript 和 Vite。浏览器通过同源 `/api/v1` 访问 Spring Boot 后端。

## 本地联调

1. 按[后端说明](../../docflow-backend/backend/README.md)配置 MySQL 和 JDK 21。在 `docflow-backend/backend` 中运行 `.\mvnw.cmd spring-boot:run "-Dspring-boot.run.profiles=local-demo"`。首次启动会自动执行 Flyway V5。
2. 在本目录运行 `npm.cmd ci` 和 `npm.cmd run dev`，打开终端打印的地址。默认代理目标为 `http://127.0.0.1:8080`。如需更换，修改 `.env.local` 中的 `DOCFLOW_API_TARGET` 并重启 Vite。
3. 审核员账号为 `demo-reviewer-internal`，保荐机构账号为 `demo-reviewer-a` 和 `demo-reviewer-b`。首次创建账号时使用 `docflow-backend/.env.local` 中对应的密码。

运行 `npm.cmd run build` 生成 `dist`。使用后端 Compose 部署时，设置 `DOCFLOW_FRONTEND_DIST=../docflow-frontend-1217/docflow-frontend/dist` 后重建 Nginx 容器，使其挂载新版。

## 后端修改对照

| 文件 | 原有行为 | 本次修改 |
|---|---|---|
| [AnnotationController.java](../../docflow-backend/backend/src/main/java/com/docflow/backend/transfer/AnnotationController.java) | 只有版本记录与通过、打回意见，批注请求返回 404 | 新增 `GET /api/v1/files/{fileId}/annotations` 跨版本查询和同路径 `POST` 新增、回复、处理与重新打开。审核员可查看所有提交版，保荐机构只可查看和回复本机构打回版批注。沿用会话、CSRF 和幂等校验，写入 `ANNOTATE`、`ANNOTATION_REPLY`、`ANNOTATION_RESOLVE`、`ANNOTATION_REOPEN` 审计事件。 |
| [V5__file_annotations.sql](../../docflow-backend/backend/src/main/resources/db/migration/V5__file_annotations.sql) | 未存储批注、定位和回复 | 新增 `file_annotation` 表，关联文件版本、作者和父批注，保存页码、相对坐标、引用、正文及处理状态。原业务表和 V1 至 V4 不变。 |
| [后端 README](../../docflow-backend/backend/README.md) | 未说明批注 | 补充接口字段、权限和迁移说明。 |

[1217 OpenAPI 契约](docs/openapi.yaml) 包含批注和后端已返回的 `Project.canDownload`。原有提交、审核、下载和预览接口保持不变。
