# RestLite 仓库介绍

## GitHub About 一句话描述

**中文：** 基于 Tauri、Rust、SQLite 与原生 TypeScript 的轻量本地优先 API 调试工具，支持 HTTP、WebSocket、SSE、环境变量、鉴权、断言、变量提取、代码片段生成、批量运行与测试报告导出。

**English：** A lightweight local-first API debug client built with Tauri, Rust, SQLite and native TypeScript. It supports HTTP, WebSocket, SSE, environment variables, auth, assertions, variable extraction, code snippet generation, batch runs and test reports.

## README 开头简介

RestLite 是一个面向本地开发场景的轻量 API 调试桌面工具。后端采用 Rust + Tauri 构建，使用 SQLite 持久化已保存请求、收藏、分组、历史和环境变量；前端使用 Vite + 原生 TypeScript，提供简洁的多标签请求编辑、响应查看、鉴权配置、断言校验和批量测试能力。

与重量级接口管理工具相比，RestLite 更强调启动速度、本地优先和直接可用：数据默认保存在本机，不强制账号体系，也不依赖云端同步；同时保留日常接口调试所需的核心能力，包括请求头 / 参数管理、环境变量、前置脚本、示例库、历史对比、批量运行和 HTML / JUnit XML / JSON 报告导出。

除一次性 HTTP 请求外，RestLite 还支持 WebSocket 连接调试和 SSE 订阅推送查看，可覆盖常见的 REST 接口、长连接消息和基础回归测试场景。

## 推荐 GitHub Topics



```
api-client
http-client
rest-api
api-testing
postman-alternative
tauri
rust
sqlite
typescript
websocket
sse
request-debugging
```

## 适合使用场景



* 本地调试 REST 接口、查询参数、请求头、表单文件上传和响应体。

* 调试 Bearer Token、Basic Auth、API Key 或自定义请求头鉴权。

* 使用多环境变量、动态变量和前置脚本处理签名、时间戳、随机值等请求细节。

* 保存常用请求、收藏高频接口、按文件夹分组，并从历史记录回看响应快照。

* 对响应做状态码、JSON 字段、响应头、文本包含、正则和耗时断言。

* 串联接口调用并从响应中提取变量，供后续请求使用。

* 批量运行已保存请求或按参数文件逐批发送，导出 HTML、JUnit XML 或 JSON 报告。

* 把当前 HTTP 请求转换为 cURL、JavaScript fetch/axios、Python requests 或 Go net/http 代码片段。

* 查看 WebSocket 收发消息，或订阅 SSE 服务端推送事件。

## 技术栈



| 层        | 技术                |
| -------- | ----------------- |
| 桌面框架     | Tauri v2          |
| 后端语言     | Rust              |
| HTTP 客户端 | reqwest           |
| 本地数据库    | SQLite / rusqlite |
| 前端构建     | Vite 5            |
| 前端语言     | 原生 TypeScript     |
| 并发运行时    | tokio             |
| 许可证      | MIT               |

## 仓库定位

RestLite 是一个可持续迭代的桌面端 API 调试工具原型与轻量替代品。当前版本优先保证本地请求调试、记录管理和批量测试的可用性，后续可继续向团队协作、Mock 服务、云端同步和更完整的协议调试方向扩展。