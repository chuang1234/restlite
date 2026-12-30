# RestLite · 轻量 API 调试工具

> 本地优先的桌面 API 调试客户端：支持 HTTP、WebSocket、SSE、环境变量、鉴权、断言、变量提取、批量运行与测试报告导出。

RestLite 是一个基于 **Tauri v2 + Rust + SQLite** 的桌面端 HTTP 调试客户端，前端使用 **Vite + 原生 TypeScript**。目标是提供一个启动快、本地优先、界面简洁的轻量 API 调试工具，覆盖常用的请求调试、鉴权、环境变量、断言、变量提取、批量运行和报告导出场景。

> 当前版本：`1.3.0`；当前安装包主要面向 Windows x64。

[仓库介绍](REPO_INTRO.md) · [发布记录](RELEASE_NOTES.md) · [许可证](LICENSE)

<p align="center">
  <img src="docs/assets/main-interface.png" alt="RestLite 主界面" width="96%" />
</p>

<p align="center"><em>主界面：左侧为环境、已保存、收藏夹与历史，右侧为请求编辑区和响应区</em></p>

## 功能总览

### HTTP 请求调试

- 支持 `GET`、`POST`、`PUT`、`DELETE`、`PATCH`、`HEAD`、`OPTIONS` 方法。
- 请求体支持 `raw`、`json`、`text`、`form-data`；`form-data` 支持文件上传。
- 查询参数与请求头支持逐行启停，参数行可临时停用而不删除。
- 请求超时、自动跟随重定向、代理地址、自签/无效证书开关在设置中配置。
- 请求发送过程中可再次点击发送按钮取消当前请求。
- 「代码片段」按本次实际发送的请求生成 cURL、JavaScript fetch/axios、Python requests、Go net/http 片段；环境变量与动态变量会替换为真实值，支持语言切换与一键复制。

### 鉴权与 Cookies

- 支持无鉴权、Bearer Token、Basic Auth、API Key、自定义请求头。
- **签名（HMAC / 摘要）**：算法可选 **HMAC-SHA256**、**MD5**、**SHA-1**、**SHA-256 普通摘要**；HMAC 的 Secret 作为 HMAC 密钥，普通摘要的 Secret 按拼接规则首尾包裹进待签名串（不作密钥）。可配置拼接模板——前置段（AppKey / API 名）、查询参数是否参与、按 key 字典序排序、参数格式（直连 / `k=v` / `k=v&k=v`）、是否拼接请求体、待签名串首尾是否包裹 Secret；段落之间可选直连 / 换行 `\n` / `&` / `:` 分隔；可在签名串最前面加入当前毫秒时间戳，并把同一时间戳写入独立的请求头（避免两处分别取值产生漂移）。输出支持小写 HEX、大写 HEX、Base64，签名可放入请求头或查询参数。内置「密钥首尾包裹（小写）」「排序拼接（大写）」「AppKey + Body」「时间戳前缀 + Body（换行分隔）」「时间戳 + Body（Base64 输出）」「时间戳 + AppKey + Body（& 连接）」「查询参数字典序签名（k=v&k=v，不含 Body）」「MD5·字典序参数 + 首尾 Secret（小写）」「SHA-1·时间戳 + Body（换行分隔）」「SHA-256 摘要·AppKey + Body（小写）」等常用模板，发送时按当前请求动态计算，支持变量占位。鉴权弹窗内提供**签名预览**：先用分步文字展示当前配置的签名计算逻辑（待签名串组成段与分隔符、Secret 是否包裹、算法、输出编码、签名投放位置），再实时显示参与签名的原文（时间戳、参数、body 拼接结果）与最终签名值，便于和服务端验签结果逐项对拍。JSON 请求体在发送和签名前会统一紧凑化为单行（合法 JSON 去除换行与美化空格，非法 JSON 保持原文），保证签名原文与实际传输字节一致，兼容按行读取 body 的服务端。
- 鉴权信息会写入当前请求头，并随请求一起保存。
- 服务端通过 `Set-Cookie` 下发的 Cookie 会自动携带。
- 设置面板中可查看、新增、删除或清空 Cookie。
- Cookie 已持久化到本地 SQLite，重启应用后仍然保留。
- 敏感信息掩码：Authorization、Cookie、Token、密码、密钥等凭证字段的值默认打码显示，真实值仍保留用于发送与保存；可在设置中关闭。

### 环境变量与动态变量

- 支持多环境管理，每个环境保存独立的 `{{变量名}}` 变量表；侧边栏「变量」面板可直接查看当前环境与全局变量的键值，敏感字段默认遮蔽、可一键切换显示、复制或删除，新增与批量编辑在「管理」弹窗中完成。
- **全局变量**对所有环境共享；同名的环境变量会覆盖全局值。取值优先级从高到低：批量参数 → 当前环境变量 → 全局变量。面板中环境变量标注「覆盖全局」，被覆盖的全局变量标注「被环境覆盖」。
- 变量值里可再引用其他变量（嵌套引用，最多展开 5 层以避免循环引用），例如 `baseUrl=https://{{host}}/api`。
- 变量支持按 `.env`（`KEY=value`，`#` 注释）或 JSON 对象导入，也可导出为 `.env` 文件或复制为 JSON。
- 地址、查询参数、请求头、请求体、表单字段和前置脚本中均可使用变量占位符。
- 内置动态变量：

  | 变量 | 含义 |
  |---|---|
  | `{{$timestamp}}` | 秒级 Unix 时间戳 |
  | `{{$timestampMs}}` | 毫秒级 Unix 时间戳 |
  | `{{$isoDate}}` | ISO 日期 |
  | `{{$isoDateTime}}` | ISO 日期时间 |
  | `{{$uuid}}` | UUID |
  | `{{$randomInt}}` | 随机整数 |
  | `{{$randomInt(1,100)}}` | 指定区间随机整数 |
  | `{{$randomString}}` | 随机字符串 |

### 前置脚本

在发送请求前可编写轻量脚本，用于动态修改请求、读写环境变量和输出日志：

```js
env.set('sign', 'abc')
request.setHeader('sign', env.get('sign'))
request.url = request.url + '&from=script'

// 也可以直接返回覆盖对象
return { url, method, headers, body }
```

- 可访问 `request.method`、`request.url`、`request.body`、`request.headers`。
- 可使用 `request.setHeader(name, value)`、`request.removeHeader(name)`。
- 可使用 `env.get(name)`、`env.set(name, value)` 读写当前环境变量。
- `log(... )` 用于输出脚本日志。
- 脚本执行超时时间为 5 秒；脚本出错会中止本次发送并提示原因。

### 已保存、收藏夹与历史

- **已保存**：把请求保存到分组文件夹；首次保存时可选择分组或新建分组，也可为请求添加多个标签。
- **标签**：保存或后续在列表项上点击「标签」即可维护多标签；列表项展示标签徽标，侧栏顶部按标签 chips 点击筛选，支持再次点击取消筛选。
- **排序**：已保存列表可在「最近更新」和「名称 A→Z」之间切换，偏好自动保留。
- **分组管理**：分组标题悬停可重命名；列表项点击「移动」可把请求改放到其他分组，或移回未分组。
- **收藏夹**：收藏只是独立标记，不会把请求从已保存或分组中移走；取消收藏也不会删除记录。
- **历史记录**：每次发送都会保存本次请求入参与响应出参快照，包括方法、地址、请求头、请求体、选项、状态码、耗时、响应头和响应体；点击历史可回看当时的完整请求与响应。
- **历史筛选与复用**：历史列表可按 URL/方法关键词、请求方法、响应状态（成功 2xx / 失败 4xx·5xx / 无响应）筛选；每条记录可「副本」在新标签页打开，或「存为」直接保存到已保存请求。
- 侧边栏支持收起/展开分组；全局搜索可同时筛选历史记录、收藏夹和已保存请求。
- 从已保存删除会同时取消收藏；删除和移出操作都会弹出确认框。

### 响应查看、示例与对比

- 响应体自动识别 JSON、XML、表单文本并进行高亮。
- JSON 大括号点击后可高亮配对的另一半。
- 支持格式化 JSON、复制入参、复制出参。
- 可把典型响应保存为响应示例。
- 支持在当前响应、示例和历史响应之间做行级差异对比。
- 二进制响应会显示类型和大小，可预览图片或下载响应文件。

### 断言与变量提取

- **断言**覆盖：
  - 状态码：等于、不等于、小于 / 大于 / 小于等于 / 大于等于、2xx 成功；
  - JSON 字段：等于、不等于、包含、存在、类型为（string / number / boolean / array / object / null）、数组长度、大小比较；
  - 响应头：等于、不等于、包含、存在；
  - 响应体：包含文本、为空；
  - 正则表达式匹配、响应耗时（毫秒）比较。
- **变量提取**支持从 JSON、正则表达式、响应头、状态码、响应体中取值，并写回当前环境；正则末尾用 `#2` 指定提取第 2 个捕获组（缺省取第 1 组）。
- 提取出的变量可直接供后续请求使用，适合“先登录获取 Token，再调用业务接口”的链路。

### 批量运行与测试报告

- **顺序运行**：按顺序执行已保存请求；每条请求发送前重新读取当前环境变量，前一条提取的变量会立即供后续请求使用。
- **参数文件批量**：选择一个已保存请求和参数文件，按文件顺序逐批发送。
- 参数文件支持：
  - CSV / TSV：第一行为列名，每行一批参数；
  - JSON：对象数组，每项一批参数。
- 运行日志记录每批请求的批次参数、入参（方法、URL、请求头、请求体）和出参（状态码、耗时、响应头、响应体）。
- 报告支持导出 HTML、JUnit XML 和 JSON：
  - HTML：可直接在浏览器中查看统计、断言和响应快照；
  - JUnit XML：可接入 CI 或测试平台；
  - JSON：便于二次处理。

<p align="center">
  <img src="docs/assets/batch-run.png" alt="RestLite 批量运行弹窗" width="86%" />
</p>

<p align="center"><em>批量运行：支持顺序执行已保存请求，或按参数文件逐批发送，并导出测试报告</em></p>

### 导入、导出与备份

- 从 curl 命令解析并填入编辑器。
- 导入 OpenAPI 3、Swagger 2、Postman Collection v2.x JSON，批量生成已保存请求并自动创建分组。
- 导出本地数据备份：已保存请求、收藏、文件夹、历史入参与出参快照、环境变量与全局变量、请求设置打包为 JSON。
- 从备份恢复时只追加数据，不覆盖已有记录。

### WebSocket 与 SSE

除一次性 HTTP 请求外，编辑器顶部可在 **HTTP / WebSocket / SSE** 三种模式之间切换；标签页会分别显示 `WS`、`SSE` 标识，请求方法下拉在长连接模式下会禁用。

<p align="center">
  <img src="docs/assets/websocket-sse.png" alt="RestLite WebSocket 调试界面" width="96%" />
</p>

<p align="center"><em>WebSocket 模式：填写 `wss://` 或 `ws://` 地址，连接后在请求体中发送文本消息</em></p>

#### 连接状态

响应区左侧的状态徽章会显示当前长连接状态：

| 状态 | 含义 |
|---|---|
| 未连接 | 当前标签页尚未建立长连接 |
| 连接中… | 正在连接 WebSocket 或订阅 SSE |
| 已连接 | 连接已建立，可发送消息或接收推送 |
| 已断开 | 连接已由手动操作或服务端关闭 |
| 连接错误 | 地址、网络、鉴权或服务端返回导致连接失败 |

#### WebSocket 调试流程

1. 在顶部模式下拉选择 `WebSocket`，地址栏填写 `ws://` 或 `wss://` 地址。
2. 地址协议会自动归一化：
   - 已填写 `ws://`、`wss://` 时保持原样；
   - `http://` 自动转为 `ws://`，`https://` 自动转为 `wss://`；
   - 未填写协议时默认补 `ws://`。
3. 点击「连接」建立连接；连接中按钮变为「断开」，可手动取消连接。
4. 连接成功后，在「请求体」中填写要发送的文本消息，点击「发送消息」；当前消息会通过 WebSocket 连接发出。
5. 右侧消息面板按时间列出**系统、发送、接收、错误**四类消息：
   - 接收文本消息直接显示内容；
   - 二进制消息显示为 `[二进制消息]`；
   - 连接关闭时记录关闭码（若服务端返回）。
6. 点击「断开」、关闭标签页或切换请求时，会主动释放当前 WebSocket 连接，避免残留长连接。

示例地址：

```text
wss://echo.example.com/chat?token={{token}}
```

#### SSE 订阅流程

1. 在顶部模式下拉选择 `SSE`，地址栏填写 `http://` 或 `https://` 事件订阅地址。
2. 地址协议会自动归一化：
   - 已填写 `http://`、`https://` 时保持原样；
   - `ws://` 自动转为 `http://`，`wss://` 自动转为 `https://`；
   - 未填写协议时默认补 `http://`。
3. 点击「连接」订阅服务端推送；连接成功后显示系统消息。
4. 服务端每推送一条事件，消息面板都会记录事件名（默认 `message`）和事件数据；连接错误或断开会显示错误提示。
5. 点击「断开」或关闭标签页时，会主动关闭 `EventSource` 订阅。

示例地址：

```text
https://example.com/events?token={{token}}
```

#### 消息记录与当前限制

- 每条标签页最多保留 500 条连接消息，超出后自动丢弃最早消息；新消息会自动滚动到底部。
- WebSocket 当前仅支持发送文本消息，不支持手动设置子协议、二进制帧发送或自定义压缩选项。
- SSE 基于浏览器原生 `EventSource`，不支持自定义请求头、重连间隔或额外事件监听配置。
- 长连接鉴权一般把 Token 放在 URL 查询参数中；同域 Cookie 会按浏览器原生请求行为携带。
- 连接消息不会写入 SQLite 历史记录，关闭标签页后清空。

### 应用内更新

- 应用启动后会检查 GitHub Release 上的更新清单；设置面板中也可点击「检查更新」手动触发。
- 发现新版本后会弹窗展示新版本号和更新说明，用户确认后在应用内下载签名更新包，安装完成后自动重启。
- 更新包使用 Tauri minisign 签名校验；公钥已写入 Tauri 配置，私钥保存在本机构建环境，不进入仓库。
- 首次包含更新插件的版本需要手动安装一次；从该版本之后，后续新版本可通过应用内更新获取。

`latest.json` 使用 Tauri 更新清单格式，示例如下：

```json
{
  "version": "1.3.0",
  "notes": "本次更新包含签名鉴权引擎（HMAC / MD5 / SHA-1 / SHA-256）、签名预览与请求排序。",
  "pub_date": "2026-12-30T17:34:50+08:00",
  "platforms": {
    "windows-x86_64": {
      "url": "https://github.com/chuang1234/restlite/releases/latest/download/RestLite_1.3.0_x64_en-US.msi",
      "signature": "<粘贴对应 .sig 文件的完整内容>"
    }
  }
}
```

## 快速开始

应用内点击左下角「使用说明」或按 `F1` 可查看分组导航的操作指引。

<p align="center">
  <img src="docs/assets/help-guide.png" alt="RestLite 使用说明弹窗" width="86%" />
</p>

<p align="center"><em>使用说明：覆盖快速上手、环境变量、鉴权、前置脚本、断言、批量运行和本地存储</em></p>

### 环境要求

- Node.js 18+
- Rust Stable（包含 Windows MSVC 构建工具链）
- Tauri 2 运行所需的系统依赖

### 安装依赖并启动开发环境

```powershell
# 安装前端依赖
npm install

# 启动 Vite dev server 与 Tauri 桌面窗口
npx tauri dev
```

仅调试前端页面：

```powershell
npm run dev
```

### 前端构建与桌面打包

```powershell
# 构建前端静态资源到 dist/
npm run build

# 构建 Tauri release 版本
npx tauri build
```

仅生成 Windows MSI 安装包：

```powershell
npx tauri build --bundles msi
```

发布带更新签名的 Windows 安装包时，需要在构建环境中提供签名私钥路径：

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "$HOME\.tauri\restlite.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npx tauri build --bundles msi
```

构建完成后，除 MSI 安装包外会生成对应的 `.sig` 签名文件。发布 Release 时，需将安装包、`.sig` 与 `latest.json` 一并上传到 Latest Release；应用通过仓库配置中的清单地址读取新版本信息。

后端检查可在 `src-tauri` 目录下执行：

```powershell
cargo check
```

## 目录结构

```text
restlite/
├── index.html                    # 前端入口页面
├── package.json                  # 前端依赖与脚本
├── vite.config.ts                # Vite 配置
├── README.md
├── src/
│   ├── api.ts                    # Tauri invoke 封装、类型定义与后端命令映射
│   ├── main.ts                   # 界面状态、标签页、请求组装、断言、提取、批量与导入导出
│   └── style.css                 # 全局样式与组件样式
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json           # Tauri 窗口、版本、产品名与打包配置
    ├── build.rs
    ├── capabilities/default.json  # Tauri 权限配置
    ├── icons/                    # 应用图标资源
    ├── gen/                      # Tauri 生成的 ACL/Schema，不要手动编辑
    └── src/
        ├── main.rs                # Tauri 程序入口
        ├── lib.rs                 # 应用状态与命令注册
        ├── db.rs                  # SQLite 建库、建表与迁移
        └── commands.rs            # HTTP 请求、Cookie、持久化、文件导出等后端命令
```

## 数据存储

### SQLite 数据库

以下数据保存在本机 SQLite 数据库中：

- 已保存请求
- 收藏标记
- 文件夹分组
- 历史记录与响应快照
- 响应示例
- 断言规则、提取规则、前置脚本

数据库位置：

- Windows：`%APPDATA%\restlite\restlite.db`
- macOS：`~/Library/Application Support/restlite/restlite.db`
- Linux：`~/.local/share/restlite/restlite.db`

### 本机应用存储

环境变量、当前环境、请求设置、标签页草稿、侧边栏收起状态和编辑区高度保存在 WebView 本地应用存储中，不上传云端。

### Cookie

Cookie 保存在本地 SQLite 的 `cookies` 表中，随应用持久化；手动新增、服务端 `Set-Cookie` 下发、删除和清空都会同步写入数据库，重启应用后保留。

### 敏感信息脱敏

对 Authorization、Cookie、Token、密码、密钥等敏感凭证字段，界面默认以密码掩码显示（真实值仍保留在内存与本地存储中，不影响发送、保存和重放）；开关位于「设置 → 敏感信息掩码」，可按需关闭。

## 批量运行参数文件示例

### CSV 参数文件

```csv
order_sn_list
261214TMQ2A6NM
261215XXXXXXXXX
```

### POST JSON 模板

```json
{
  "saleChannel": 19001,
  "method": "GET",
  "urlParams": {
    "order_sn_list": "{{order_sn_list}}",
    "response_optional_fields": "buyer_user_id,order_sn_list,..."
  },
  "bodyParams": {},
  "url": "/api/v2/order/get_order_detail"
}
```

注意事项：

- 字符串占位符要写在双引号内；数字、布尔值不加引号。
- 固定字段保持原样，不要删除空对象或空数组字段。
- 请求头需要包含 `Content-Type: application/json`。
- 批量运行时，参数文件中的同名变量会覆盖当前环境变量。

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl + T` | 新建标签页 |
| `Ctrl + W` | 关闭当前标签页 |
| `Ctrl + K` | 打开全局搜索 |
| `Ctrl + Enter` | 发送 / 取消请求 |
| `F1` | 打开使用说明 |
| `Esc` | 关闭弹窗 |

标签页右键菜单支持：关闭其他、关闭左侧、关闭右侧。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Tauri v2 |
| 后端语言 | Rust |
| HTTP 客户端 | reqwest（rustls-tls、json） |
| 本地数据库 | SQLite，通过 rusqlite bundled 编译 |
| 前端构建 | Vite 5 |
| 前端语言 | 原生 TypeScript |
| 并发运行时 | tokio |

## 后端命令概览

前端通过 Tauri `invoke` 调用 Rust 命令，主要命令包括：

- 文件夹：`list_folders`、`create_folder`、`delete_folder`、`rename_folder`
- 已保存请求：`list_saved`、`save_saved`、`delete_saved`、`set_favorite`、`list_favorites`、`set_saved_tags`、`set_saved_folder`
- 历史与示例：`list_history`、`get_history_response`、`list_examples`、`save_example`、`delete_example`、`clear_history`
- Cookie：`list_cookies`、`set_cookie`、`delete_cookie`、`clear_cookies`
- 导入导出：`import_history`、`export_backup_file`、`reveal_in_folder`
- HTTP：`send_request`、`cancel_request`

## 当前限制与后续方向

- 暂无团队云端同步、多人协作和接口共享能力。
- 暂无 Mock Server、定时任务和 Webhook 触发能力。
- OpenAPI / Swagger / Postman 导入覆盖常见路径、方法、参数和请求体，但未完整实现 OpenAPI 全量 Schema 校验。
- Cookie 已持久化到本地 SQLite，但仍为按 host/name 维护的轻量 Cookie Jar，不维护完整的跨域 Cookie 策略（Path、SameSite、过期时间等）。
- WebSocket / SSE 受浏览器原生 API 限制，不能手动添加自定义请求头。
- 前置脚本是轻量沙箱，不是完整 Node.js 运行时，危险系统能力已受限。

## 隐私说明

RestLite 的请求记录、收藏、分组、历史、环境变量和设置均保存在本机，不会主动上传到云端。批量运行报告和备份文件仅在用户主动导出时保存到本机下载目录。

## 许可证

RestLite 基于 **MIT License** 发布，完整许可证文本见仓库根目录的 [`LICENSE`](LICENSE) 文件。

MIT 协议允许在保留版权声明和许可证文本的前提下，自由使用、复制、修改、合并、发布、分发、再许可和商用本软件。项目所引用的第三方开源依赖仍遵循各自原始许可证。
