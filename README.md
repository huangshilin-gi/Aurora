# Aurora 本地开发

本地 Next.js 服务只监听 `127.0.0.1:3000`，通过 HTTP 访问。PostgreSQL 通过 SSH 本地端口转发连接，数据库 URL 使用 `127.0.0.1:15432`。

## 准备配置

先复制环境变量模板：

```bash
cp .env.example .env
```

在 `.env` 或 `.env.local` 中设置 `DATABASE_URL`，保留本地转发地址和数据库名，并将示例密码替换为实际密码：

```dotenv
DATABASE_URL=postgresql://root:your_password@127.0.0.1:15432/aurora_sql
```

如果密码包含 `@`、`:`、`/`、`#` 等 URL 特殊字符，需要先进行百分号编码。不要提交 `.env`。

## 启动 SSH 隧道

在一个终端运行下面的命令，将占位值替换成宝塔服务器的 SSH 用户、公网 IP 和 SSH 端口：

```bash
ssh -N -L 127.0.0.1:15432:127.0.0.1:5432 -p SSH_PORT SSH_USER@SERVER_IP
```

保持该终端运行。这个隧道只在本机 `127.0.0.1:15432` 监听，并把连接转发到服务器本机的 PostgreSQL `127.0.0.1:5432`。结束隧道时按 `Ctrl+C`。

## 迁移数据库并启动

隧道启动后，在另一个终端运行：

```bash
npm install
npm run db:migrate
npm run dev
```

`db:migrate` 按顺序应用尚未执行的 SQL 迁移。已有画布、创作记录和素材表会登记为初始迁移已完成，并只应用后续迁移。迁移工具会读取 `.env.local` 和 `.env`，每次迁移使用事务。

打开 `http://127.0.0.1:3000`。数据库健康检查地址为 `http://127.0.0.1:3000/api/health`。成功时返回 `{"status":"ok","database":"ok"}`，隧道或数据库不可用时返回 HTTP 503。

## 应用与 PostgreSQL 同机部署

当 Next.js 与 PostgreSQL 运行在同一台服务器上，服务器的 `.env.local` 可以直接使用 PostgreSQL 的回环地址：

```dotenv
DATABASE_URL=postgresql://your_user:your_password@127.0.0.1:5432/aurora_sql
```

应用和迁移脚本均支持回环地址上的 `5432` 和 `15432`，数据库 URL 可省略 `sslmode`。

## 账号与数据接口

用户可在登录页使用邮箱、密码和邀请码注册，也可使用邮箱和密码登录。密码由服务端校验并以 scrypt 哈希保存，登录状态保存在服务端会话表和 HTTP-only Cookie 中。画布、创作记录和素材接口按登录用户隔离。首次注册的账号会接管旧的 `admin` 数据，浏览器内原有的创作记录会在首次读取时迁入数据库。

每个新账号默认有 200 积分。积分兑换接口接受固定兑换码 `66666`，每次增加 200 积分。GPT Image 2 每张消耗 20 积分，Doubao-Seedream 每张消耗 10 积分，Minimax H3 视频任务消耗 60 积分。积分扣减在服务端原子执行，余额不足时不会提交生成请求。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/api/auth/register` | 注册账号并创建登录会话 |
| POST | `/api/auth/login` | 登录并创建会话 |
| GET | `/api/auth/session` | 查询当前登录用户 |
| POST | `/api/auth/logout` | 注销当前会话 |
| GET | `/api/points` | 查询当前积分 |
| POST | `/api/points` | 使用 `{"code":"66666"}` 兑换 200 积分 |
| GET | `/api/canvases` | 列出画布摘要 |
| POST | `/api/canvases` | 创建画布，JSON 请求体为完整画布文档 |
| GET | `/api/canvases/{id}` | 读取画布 |
| PUT | `/api/canvases/{id}` | 更新画布，JSON 请求体为完整画布文档 |
| DELETE | `/api/canvases/{id}` | 删除画布 |
| GET | `/api/creations` | 列出创作记录 |
| POST | `/api/creations` | 创建创作记录，JSON 请求体为 `{"node": ...}` |
| GET | `/api/creations/{id}` | 读取创作记录 |
| PUT | `/api/creations/{id}` | 更新创作记录，JSON 请求体为 `{"node": ...}` |
| DELETE | `/api/creations/{id}` | 删除创作记录 |
| POST | `/api/assets` | 保存素材字节，使用 `X-Asset-Id: canvas-asset:{uuid}` 和素材 MIME `Content-Type`，请求体为原始字节 |
| GET | `/api/assets/{assetId}` | 读取素材 |
| DELETE | `/api/assets/{assetId}` | 删除素材 |

除健康检查外，账号与数据接口需要有效登录会话。接口返回 JSON 错误信息和对应 HTTP 状态码。素材上传上限为 250 MB。
