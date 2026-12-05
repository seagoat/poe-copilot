# 02 · Harness 解耦：runtime / MCP 传输 / 每个宿主一套 UI

状态：P0–P3 已落地（2026-12-05）。Antigravity 行为未变，DSH 侧已可用。

## 为什么要拆

原来是三层糊在一起：`packages/server` 的 2839 行 `server.ts` 里同时有
（a）业务编排 `CopilotRuntime`、（b）54 个 MCP 工具声明、（c）MCP 传输；
`packages/ui` 的 `App.tsx` 里同时有（d）视图和（e）MCP App 的宿主协议。

新增一个 harness（DSH）时，唯一不能复用的是 (c) 和 (e)。所以把它们各自收成一个薄层，
其余原样共享。

## 现在的分层

| 层 | 包 | 认识宿主吗 | 内容 |
| --- | --- | --- | --- |
| 游戏无关内核 | `@poe-copilot/core` | 不 | 模型、诊断引擎、goal/todo/annotation 存储 |
| 编排核心 | `@poe-copilot/runtime` | **不** | `CopilotRuntime`（上游 MCP hub、缓存、dashboard 组装）、**唯一工具表** `defineCopilotTools(registrar, runtime)` |
| MCP 传输 | `@poe-copilot/server` | 只认识 MCP | `McpServer` + `ui://` 资源；工具表由 runtime 提供 |
| 视图 | `@poe-copilot/ui` | 不（只认识 `CopilotTransport`） | React 视图 + 单一宿主接缝 `transport.ts` |
| Antigravity 传输 | 同上（`createAntigravityTransport`） | ext-apps | `App`、`callServerTool`、`sendMessage`、host theme |
| DSH 传输 | 同上（`createDshTransport`） | HTTP | `fetch /poe/api/call` |
| DSH bundle | `@local/poe-copilot-dsh` | 只认识 DSH | Host 路由 + 原生侧边栏 tab |

`ToolRegistrar` 是唯一的新抽象：`registerTool(name, definition, handler)`。MCP server
把 `McpServer` 结构转型传进去；DSH host 传一个收集器，把 handler 存成 map 供 HTTP 派发。
两边拿到的工具完全一致（单测 `tool table registers every copilot tool exactly once` 钉住 54 个）。

## DSH bundle 的两半

- `lib/host.js`（esbuild 单文件，1.1 MB，含 runtime/core/MCP SDK/zod）：注册
  `GET /poe/app`、`GET /poe/api/tools`、`POST /poe/api/call`；懒连接上游 MCP。
- `client.js`（手写，`window.__ModuleLoader__.load` 格式）：`ctx.sidebarRightTabs.register`
  注册 tab kind `poe-copilot`，`ctx.slots.register('sidebar.right.pane.tab')` 挂 iframe。

iframe 是刻意选择：一份 React 树同时服务两个 harness，代价是面板拿不到 DSH 的
theme token / locale（用 `window.__POE_COPILOT_HOST__` 注入 + 自带深色样式兜住）。
要彻底原生，后续可以只把视图换成 DSH primitives，transport 与工具表不动。

## 共用状态

`config.dataDir` 与 Antigravity 的 `PLUGIN_DATA` 指向同一处（默认 `E:/worksrc/poe-copilot/.data`）。
TODO / 自定义 goal / 物品标注因此是一份日志，两边接力决策。
`TodoStore` 是 read-modify-write + 原子 rename，两个进程同一毫秒写会丢一次更新（人类速度下可忽略；
要严格则需要 lockfile，见 P4）。

## 上游 MCP 子进程

runtime 会 spawn `poe-character-mcp` / `poe-trade-mcp` / `poe-appraisal-mcp` /
`pob-calc-mcp` / `poe-ninja-mcp`。DSH 直挂的那几个 MCP 与这里各起一个进程，但：

- 缓存目录、快照仓、`.rate-limit.json` 都从**上游仓库路径**推导，与 cwd、与谁 spawn 无关；
- `poe-trade-mcp` 的 `shareRateLimitAcrossProcesses: true` + `tmp+rename` 原子写 ⇒ 配额与缓存共享；
- 只有内存态（连接、进行中的池子）重复，且上游是懒连接。

## 构建 / 安装 / 验收

```powershell
pnpm build:dsh                      # UI 单文件 + host 单文件
# plugin_manager install_bundle target = packages\dsh-bundle（已装，link 到本仓）
```

验收点（均已实测）：

- `GET /poe/api/tools` → 200，`count: 54`
- `GET /poe/app` → 200，HTML 含 `__POE_COPILOT_HOST__="dsh"`
- `POST /poe/api/call {name:"app_load_state",args:{game:"poe1"}}` → 真实角色（叁翼丝瓜 Lv95，3 红）
- `packages/dsh-bundle/scripts/smoke.mjs` 可离线复跑这三条

改了 `lib/host.js` 需要重启 dsh 进程（Host 半边在 boot 时加载）；只改 UI 则重建后刷新页面即可。

## 还没做（P4）

- 面板 → 对话：把面板里的提示/缺口注入聊天输入框（DSH 侧对应 `ctx.uiSession.inputActions.insertQuote`），
  等价于 Antigravity 的 `sendMessage` / `updateModelContext`。
- 对话 → 面板：工具调用完成后通知 iframe 刷新（现在靠用户手动刷新）。
- `TodoStore` lockfile。

## 已补：原生 agent 工具（P4-1）

`ctx.tools.register` 了 11 条一等的 PoE 工具 + 1 条 `poe_copilot` 元工具（按名调用工具表里任意一条，
`app_*` 除外）。参数 schema 由 `toolInputJsonSchema()` 从**同一份 zod raw shape** 转成 JSON Schema，
所以 DSH agent 与 MCP 客户端看到的参数定义逐字一致，不会漂移。

之所以不全量注册 54 条：DSH 每一步请求都带工具 schema，54 条约等于把上下文预算再花一遍；
11 条覆盖诊断、待办、目标、PoB 实算、benchmark、身家、摊位、meta，长尾走元工具。

热重载：改完 `lib/host.js` 后 `plugin_manager set_plugin include:poe-copilot enabled:false → true`
即可重载该行（不必重启 dsh 进程）。
