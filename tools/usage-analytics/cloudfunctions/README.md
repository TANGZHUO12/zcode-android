# usage-analytics CloudBase HTTP 云函数

最小化安装量统计后端：CloudBase HTTP Function（Node.js CommonJS，监听 `9000`）+ 腾讯云 COS。
上报接口匿名开放，汇总接口必须携带读取密钥 `USAGE_READ_KEY`。
本地测试与真实部署均已执行；不包含 git 或真机操作。

## 当前部署（2026-12-20）

- CloudBase EnvId：`zcode-usage-d2gv8o9eb3eea6dbb`（上海 `ap-shanghai`）。
- HTTP 云函数：`usage-api`，`Nodejs18.15`，网关路径 `/usage-api`。
- 上报：`POST https://zcode-usage-d2gv8o9eb3eea6dbb.service.tcloudbase.com/usage-api/v1/usage/report`。
- Mac 汇总：`GET https://zcode-usage-d2gv8o9eb3eea6dbb.service.tcloudbase.com/usage-api/v1/usage/summary`，必须带 `Authorization: Bearer <USAGE_READ_KEY>`。
- 数据写入独立的私有 COS 桶 `zcode-usage-1443675672-1443675672`（上海），不使用公开更新桶。
- `USAGE_READ_KEY` 本机备份在桌面 `ZCodeUsage读取密钥.md`（0600）；云函数配置里也有，不能写进源码、日志或本文档。
- 实测：无 key 汇总 401；有 key 返回三个聚合数；同一测试 UUID 连续三次上报得到 `1/1/1`，删除测试对象后恢复 `0/0/0`，没有留下测试安装记录。

函数目录：`usage-api/`

## 设计

### 计数模型

- 一次独立安装对应一个 UUID。App 每次自动或手动检查更新都上报同一个 UUID。
- 每个 UUID 固定映射到一个 COS 对象：

  ```text
  usage-analytics/v1/installations/<小写 uuid>.json
  ```

  重复上报始终 PUT 同一个对象，因此同一 UUID 不会增加安装总数。
- 对象内容只保存两个字段，均为服务端生成的 UTC ISO 时间（毫秒精度）：

  ```json
  {"firstSeen":"2026-06-15T12:00:00.000Z","lastSeen":"2026-06-15T12:00:00.000Z"}
  ```

  - `firstSeen`：首次见到该 UUID 的服务端时间，后续上报保持不变。
  - `lastSeen`：`max(已有 lastSeen, 当前服务端时间)`，不会因重复上报或时钟回退而倒退。
  - 已有对象 JSON 损坏或字段非法时，上报会用当前时间重建该 UUID 的记录；修复前汇总会跳过它。
- 不采集、不记录、不存储 IP、设备型号、聊天、账号、工作区、硬件标识或其他字段。请求体只接受 `installationId`，包含多余字段会被拒绝。
- 不维护总数对象或缓存对象。所有汇总都是只读扫描。

### 汇总（只读，需读取密钥）

`GET /v1/usage/summary` 必须先通过 `Authorization: Bearer <USAGE_READ_KEY>` 校验；
未认证请求不会触发任何 COS 读取。校验通过后，每次请求执行：

1. 以 `MaxKeys = 1000` 和 `Prefix = usage-analytics/v1/installations/` 调用 COS 列出对象；
   按 `IsTruncated`、`NextMarker`（缺失时使用本页最后一个 `Key`）循环分页，直到取完。
2. 只接受符合固定前缀、`<小写规范 UUID>.json` 的 key，并按 UUID 去重。
3. 逐个 `GetObject` 读取记录（有上限的并发，默认 10），跳过损坏 JSON、非法时间戳、
   `lastSeen < firstSeen` 或缺失字段的坏记录；读取期间对象消失也跳过。
4. 以本次汇总开始时的服务端时间 `generatedAt` 为基准计算：
   - `total`：有效安装对象数（按 UUID 去重）。
   - `active1d`：`generatedAt - lastSeen <= 24 小时`，包含恰好 24 小时边界。
   - `active10d`：`generatedAt - lastSeen <= 10 * 24 小时`，包含恰好 10 天边界。
   - 时间比较精确到毫秒。

汇总响应只包含四个聚合字段，绝不返回 UUID 列表、COS key 或记录内容：

```json
{"total":3,"active1d":1,"active10d":2,"generatedAt":"2026-06-15T12:00:00.000Z"}
```

分页列对象、逐个读取、不写总数对象，避免了并发上报覆盖一个共享计数器的问题。

## HTTP 接口

所有响应（包括错误响应和 `OPTIONS`）都带 CORS 头：
`Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, POST, OPTIONS`、
`Access-Control-Allow-Headers: Content-Type, Authorization`。JSON 响应额外带
`Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。
`OPTIONS` 预检不要求读取密钥，任意路径返回 `204`。

### `POST /v1/usage/report`

请求：

```http
POST /v1/usage/report
Content-Type: application/json

{"installationId":"550e8400-e29b-41d4-a716-446655440000"}
```

校验规则：

- `Content-Type` 必须是 `application/json`，可带 `charset=utf-8`；其他类型或字符集返回 `415`。
- 请求体上限 **1024 字节**，按实际字节数计算（含 chunked 请求）；超限返回 `413`。
- 必须是合法 JSON 对象，且只允许一个字段 `installationId`；语法错误返回 `400 invalid_json`，
  非对象、缺字段或多字段（例如 `deviceModel`、`ip`）返回 `400 invalid_body`。
- `installationId` 必须是规范的 36 字符 UUID（8-4-4-4-12，版本位 1-8，变体位 8/9/a/b）；
  大小写不敏感，服务端统一转小写作为对象 key；非法值返回 `400 invalid_installation_id`。

成功返回 `200`：

```json
{"ok":true}
```

重复上报、同 UUID 并发上报和大小写不同的同一 UUID 都返回 `200`，且只对应一个对象。
`POST /v1/usage/report` 不需要 `USAGE_READ_KEY`，不返回统计数字、记录或 UUID 列表；
请求即使带了 `Authorization` 也会被忽略。

### `GET /v1/usage/summary`

必须携带读取密钥：

```http
GET /v1/usage/summary
Authorization: Bearer <USAGE_READ_KEY>
```

- 成功返回 `200` 和上述四个聚合字段。
- `Authorization` 缺失、格式不是 `Bearer <token>`、令牌错误时返回 `401`：

  ```http
  HTTP/1.1 401 Unauthorized
  WWW-Authenticate: Bearer
  Content-Type: application/json; charset=utf-8

  {"error":"unauthorized"}
  ```

- `Bearer` 方案名大小写不敏感，但令牌必须与 `USAGE_READ_KEY` 完全一致；不接受多余空格或额外内容。
- 比较时分别对提供值和配置值计算 SHA-256 摘要，再用 `crypto.timingSafeEqual` 做固定长度
  常量时间比较。
- 未认证请求在读取 COS 之前就被拒绝，响应不包含统计数字、UUID、记录、读取密钥或内部错误信息。
- 若 `USAGE_READ_KEY` 未配置（缺失、空串或全空白），函数启动时会因必填配置缺失直接失败；
  即使单独构造 HTTP handler 而缺少读取密钥，汇总接口也会 fail closed 返回 `401`，绝不公开返回汇总。
- 只允许 `GET`，其他方法返回 `405`。

### 常见状态码与错误码

错误响应格式：`{"error":"<code>"}`。

| 状态码 | `error` | 说明 |
| --- | --- | --- |
| 400 | `invalid_json` | JSON 解析失败或请求体为空 |
| 400 | `invalid_body` | 不是对象、缺少 `installationId` 或包含多余字段 |
| 400 | `invalid_installation_id` | UUID 格式不合法 |
| 401 | `unauthorized` | 汇总接口缺少或携带错误的 `Authorization: Bearer <USAGE_READ_KEY>` |
| 404 | `not_found` | 路径不存在（路径必须精确匹配，末尾多 `/` 也为 404） |
| 405 | `method_not_allowed` | 路径存在但方法不允许，响应带 `Allow` 头 |
| 413 | `payload_too_large` | 请求体超过 1024 字节 |
| 415 | `unsupported_media_type` | `Content-Type` 不是 JSON |
| 500 | `internal_error` | COS 或内部错误；不返回内部细节、凭据或堆栈 |

`OPTIONS` 任意路径返回 `204` 和 CORS 头。

## 文件

```text
cloudfunctions/
├── README.md
└── usage-api/
    ├── scf_bootstrap          # 可执行，LF 换行，/var/lang/node18/bin/node index.js
    ├── index.js               # 读取环境变量、创建 COS 客户端、监听 0.0.0.0:9000
    ├── package.json           # CommonJS（无 type: module），依赖 cos-nodejs-sdk-v5
    ├── package-lock.json
    ├── node_modules/          # 已安装，随函数包上传（HTTP Function 不自动安装依赖）
    ├── src/
    │   ├── app.js             # 路由、方法/路径/JSON/大小校验、Bearer 鉴权、CORS、错误映射
    │   ├── config.js          # 仅从环境变量加载四个 COS 配置和 USAGE_READ_KEY
    │   ├── validation.js      # UUID、key、时间戳、记录校验与窗口常量
    │   ├── keyed-mutex.js     # 按 UUID 串行化单实例内的读改写
    │   ├── cos-store.js       # 官方 SDK 的 getObject/putObject/getBucket 分页封装
    │   └── usage-service.js   # 上报合并与只读汇总逻辑
    └── test/                  # node:test 测试与本地假 COS
```

## 本地验证

要求 Node.js >= 18.15。测试只使用本地假 COS，不发送任何真实 COS 请求。

```bash
cd usage-api
npm run check
npm test
```

测试覆盖：首次/重复上报、同 UUID 并发上报、`lastSeen` 倒退保护、1 天/10 天边界、
非法 UUID、坏记录与杂散 key、COS 分页、汇总不含 ID、CORS、方法/路径校验、
JSON/Content-Type/1024 字节大小校验、错误处理、环境变量读取和打包约束，
以及汇总的读取密钥校验：无 Authorization、错 key、格式错误、正确 key、配置缺失 fail closed、
未认证时不触发 COS 读取、401 响应不泄露统计/ID/密钥，以及 report 无需密钥仍只返回 `{"ok":true}`。

## 部署资源与权限（当前已部署；以下是复部署说明）

以下资源已在 2026-12-20 实际准备并验证，真实参数和结果以顶部「当前部署」为准。
换账号或重建环境时按本节复部署；本仓库不会自动创建或修改这些资源。

### 资源

1. **CloudBase 环境**：1 个。当前使用顶部列出的既有环境，不为复部署随意新建。
2. **CloudBase HTTP 云函数**：1 个，名称 `usage-api`。
   - 类型：`HTTP`。创建时**不传可选的 `protocolType`**；当前腾讯云接口会拒绝本次曾尝试的
     `protocolType: "HTTP"`，去掉该可选字段后创建成功，不要盲目加回。
   - 运行时：`Nodejs18.15`（与 `scf_bootstrap` 中的 `/var/lang/node18/bin/node` 一致）。
   - 监听 `0.0.0.0:9000`，由 `index.js` 内置 Node 原生 `http` 启动。
   - 上传 `usage-api/` 整个目录：`scf_bootstrap`（可执行权限）、`index.js`、`src/`、
     `package.json`、`package-lock.json` 和 **`node_modules/`**。HTTP Function 不会自动
     `npm install`；需要重建依赖时先在本地执行 `npm ci --omit=dev` 再打包。
3. **COS 存储桶**：1 个专用私有读写 Bucket（关闭公共读，不需要 CDN/静态网站）。
   当前使用顶部的双后缀真实桶名，不用公开更新桶。
   - 数据只写入前缀 `usage-analytics/v1/installations/`。
   - 推荐与云函数同地域，减少延迟和跨地域流量；当前均为上海 `ap-shanghai`。
   - 不需要数据库、Redis 或其他状态服务。
4. **函数环境变量**（在云函数配置中设置，不入库、不写入代码/日志）：

   | 变量 | 作用 |
   | --- | --- |
   | `COS_SECRET_ID` | 具有下述最小 COS 权限的 SecretId |
   | `COS_SECRET_KEY` | 对应 SecretKey |
   | `COS_BUCKET` | 目标 Bucket 完整名称；当前是顶部列出的双后缀名称 |
   | `COS_REGION` | Bucket 地域；当前为 `ap-shanghai` |
   | `USAGE_READ_KEY` | `GET /v1/usage/summary` 的 Bearer 读取密钥；建议使用高熵随机值（例如 32 字节随机数的 Base64 或十六进制），不要包含空白字符 |

   五项均为必填且必须非空；代码没有默认值，也不会硬编码、打印或写入日志。`USAGE_READ_KEY` 仅从
   函数环境读取；缺失或全空白时函数启动会直接失败，不会以无鉴权方式运行。配置后需把同一密钥安全地
   提供给合法的汇总调用方，不要提交到仓库或打印到日志；轮换密钥时同时更新函数环境变量和调用方。

5. **公网访问配置（上报需要 App 调用、汇总需要读取密钥）**：
   - 当前使用默认域名和网关路径 `/usage-api`，创建访问入口时 `auth=false`，真实公网链已验证。
     网关把 `/usage-api/v1/usage/...` 映射到函数内的 `/v1/usage/...`。
   - 当前环境是 PostgreSQL 模式：`managePermissions(updateResourcePermission)` 明确不支持该环境，
     **不要再重复调用，也不要照搬 NoSQL 的 `aclTag: "CUSTOM"` / `rule: "true"` 配置**。本次没有新增
     或修改 OPA 策略；现有默认 OPA + 上述网关入口已在真实接口上工作，不全局放开其它资源。
   - `POST /v1/usage/report` 对 App 匿名开放，只允许最小上报请求；`GET /v1/usage/summary`
     仍必须携带与 `USAGE_READ_KEY` 匹配的 `Authorization: Bearer` 头，否则返回 `401`。
     `auth=false` 不等于 COS 公开，安装记录仍只在私有统计桶中。
   - 部署时务必在函数环境变量中配置 `USAGE_READ_KEY`，并在上线验证中确认无 key/错 key 均被拒绝。
     读取密钥只提供给合法的汇总调用方，不要放入公开客户端包、仓库或日志；如放入可被分发的客户端，
     应视为可被提取的共享凭据。
   - 建议在网关/函数入口增加速率限制、配额或 WAF 规则；当前尚未配置这些防滥用能力。

### COS 最小权限

当前部署沿用用户已有的 COS 子账号凭据，实际授权比下表更宽；代码只访问顶部指定的统计桶及其
`usage-analytics/v1/installations/` 前缀，不操作其它桶。下表是以后收紧或重建时的最小权限目标，
不是把现网授权描述成已经完成最小化。

给函数使用的子账号/角色只授予以下动作，不要使用主账号密钥：

| CAM 动作 | 用途 | 建议资源范围 |
| --- | --- | --- |
| `name/cos:GetBucket` | 分页列出安装对象（ListObjects） | 目标 Bucket 的列表权限；如账号策略支持，可再按前缀条件收紧 |
| `name/cos:GetObject` | 读取单个安装 JSON | `usage-analytics/v1/installations/*` |
| `name/cos:PutObject` | 新建/覆盖同一 UUID 的安装 JSON | `usage-analytics/v1/installations/*` |

不需要 `DeleteObject`、Bucket 创建/删除、ACL、跨域、CDN 或其他 COS 管理权限。
`GetBucket` 通常是 Bucket 级列表权限（前缀条件取决于账号的 CAM 支持情况）；如果无法限制前缀，
建议使用仅用于本统计功能的专用 Bucket。具体策略语法以部署账号的 CAM 控制台为准。

### 部署前检查清单（复部署 Gate）

- [ ] 已确认目标 CloudBase 环境及计划支持 HTTP Function 与网关访问。
- [ ] 已确认运行时可设为 `Nodejs18.15`，且 `scf_bootstrap` 有可执行权限。
- [ ] 已确认 `node_modules/` 随函数包上传，依赖为官方 `cos-nodejs-sdk-v5`。
- [ ] 已准备私有 COS Bucket 和仅包含 `GetBucket` / `GetObject` / `PutObject` 的凭据。
- [ ] 已在函数配置中设置五个必填环境变量：四个 `COS_*` 和 `USAGE_READ_KEY`，且没有写入代码仓库或日志。
- [ ] 已确认 `USAGE_READ_KEY` 为高熵随机值且不含空白字符，并已安全传递给合法汇总调用方。
- [ ] 已按环境后端核实公开访问：PG 环境使用已验证的网关/OPA 链，不调用不支持的 `managePermissions`；summary 必须另有 `USAGE_READ_KEY`。
- [ ] 已配置限流/WAF/告警，并接受上报接口无登录场景下的伪造 UUID 风险。
- [ ] 部署后验证：无 Authorization/错 Authorization 调 `GET /v1/usage/summary` 返回 401 且不返回统计；
      正确 Bearer 返回 200；`POST /v1/usage/report` 不带密钥仍只返回 `{"ok":true}`。

**当前部署及真实验证结果见顶部；限流、WAF 和告警仍未配置，不能把现网描述成已有这些保护。**

## 已知限制

1. **上报接口匿名，无法阻止恶意伪造新 UUID**：`POST /v1/usage/report` 按设计保持公开，
   `USAGE_READ_KEY` 只保护汇总查询，不能阻止攻击者生成大量合法格式的新 UUID 上报，从而抬高
   `total`、`active1d`、`active10d`。服务端只能校验格式并保证同一 UUID 不重复计数，无法验证
   请求是否来自真实安装。需要接受该风险并通过网关限流、WAF、配额或额外验证机制缓解；
   本最小实现未包含这些机制。
2. **共享静态读取密钥的边界**：`USAGE_READ_KEY` 是共享 Bearer 密钥，持有者都能查询聚合汇总
   （响应仍不包含 UUID 列表或记录内容）。它不提供用户级身份、权限区分或审计，也不能限制谁可以
   调用；若放进公开分发的客户端包中可能被提取。建议只由管理端或服务端持有，发现泄露后立即轮换
   函数环境变量和调用方配置。
3. **跨函数实例并发的极端竞争**：单个 Node 实例内用按 UUID 的互斥队列串行化读改写，`lastSeen`
   取 `max`，因此同实例的并发上报不会重复新增且 `lastSeen` 不倒退。COS `PutObject` 不提供
   条件写/CAS，两个不同函数实例同时写同一 UUID 时，理论上可能出现较旧的 `lastSeen` 覆盖较新的值，
   或丢失更早的 `firstSeen`；由于 key 固定，安装总数仍不会重复。需要严格跨实例线性一致时，
   应改用支持事务/条件写的数据存储或额外的分布式锁；本方案未引入这类复杂度。
4. **汇总成本随安装量线性增长**：每次汇总都要分页列对象并逐个读取，适合小规模统计，不是
   预聚合计数器。安装量很大时需关注 COS 请求费用、函数超时（建议评估 60 秒超时和并发）和延迟；
   不要在缺少并发安全设计的情况下直接增加共享的总数对象。
5. **不跟踪卸载**：`total` 是曾经上报过的有效安装对象数，不会因卸载减少；`active1d` / `active10d`
   只反映最后一次上报时间。App 清除数据或重新生成 UUID 会被视为新的独立安装。
6. **UUID 生命周期由 App 负责**：必须把 UUID 持久化并在每次自动/手动检查更新时复用同一个值；
   重复上报不会增加总数，但新 UUID（包括恶意伪造或重装后丢失旧值）会被计为新安装。

## 操作边界

本目录包含本地代码、依赖、测试和文档。已按顶部记录完成 CloudBase 授权、函数创建/更新、网关配置、
独立私有 COS 桶接入和真实去重验证；未执行 git 操作，也未连接真机。
除已授权的 `usage-api` 和指定统计桶前缀外，不操作其它云资源；公开更新桶完全未改。
伪造 UUID、跨实例竞争、O(N) 汇总成本和缺少限流等已知限制仍然成立。
