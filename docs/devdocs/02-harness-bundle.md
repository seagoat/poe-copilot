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

## 共用状态（真实路径）

**Antigravity 的数据在 `~/.gemini/antigravity/plugin_data/poe-copilot`**（它启动参数是
`--data_dir=${PLUGIN_DATA}`），不是仓库 `.data`。仓库 `.data` 只有 selftest/smoke 播种的残留。
DSH bundle 的 `dataDir` 因此直接指向 Antigravity 那个目录：todos / annotations /
pob-supplements / tree-scans / 自定义 goals / pinned-benchmarks 全部是一份。

实测（本机）：切过去后 `poe_manage_todo list` 立刻读到 14 条真实 PoE1 待办（含 3 条已完成），
`/poe/api/stamp` 的 annotations/goals 时间戳也变成真实值。

`TodoStore` 已加 `.lock`（`tmp+rename` + O_EXCL 锁 + 僵尸锁回收），`annotations` /
`pinned-benchmarks` / `tree-scan` 仍是裸写——并发窗口更小，但同理可加。

改 `packages/dsh-bundle/cordis.patch.yml` 的 config 后，`set_plugin enabled:false → true`
能直接生效（loader 会重读 bundle patch），不用重启 dsh。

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

## P4-2 面板 ↔ 对话（已落地）

侧边栏 tab 的 body 只拿到 `{sidebar, panel, tab}`，**拿不到** `inputActions`（那是
conversation slot 的标准 prop，且 `conversation.composer.dock` 渲染时传的是空 props），
所以「面板直接往输入框塞字」在公开 API 里走不通。改用宿主侧通道：

| 面板动作 | 路由 | 宿主调用 | 语义 |
| --- | --- | --- | --- |
| 挂入上下文 | `POST /poe/api/inject {mode:'context'}` | `agent.inject(message)` | 只进下一步上下文，不唤醒 agent |
| 发到对话 | `POST /poe/api/inject {mode:'prompt'}` | `agent.followup(message)` | 排队一轮普通 follow-up 并唤醒 |

关键细节：

- `Agent` 把 `Inbox` 的方法**代理到自己身上**（`agent.inject` / `agent.followup`），
  `agent.inbox.inject` 在运行时不存在 —— 这点只有读 better-sidebar 的实现才能确认。
- session id 来自侧边栏 DOM：`data-sidebar-right-session`（client.rs 侧重 `sidebarSessionId()`
  沿 `parentElement` 找）。注册表键是 **带前缀** 的 `session-<uuid>`，路由对两种拼写都试。
- `UserMessage` 是 `{ id, role:'user', content:[{type:'text',text}], source:{kind:'user'} }`，
  id 自己生成即可。
- 实测：`mode:'context'` 注入后，下一步的上下文里出现原文（本轮已验）。

反向（对话 → 面板）走 `/poe/api/stamp` 轮询，见下。

## 布局同步（最小版已落地）

`ui-state.json` 放共享 dataDir，两个 harness 各读写同一份：

| 端 | 通道 |
| --- | --- |
| DSH | `GET/PUT /poe/api/ui-state` |
| Antigravity | `app_ui_state_get` / `app_ui_state_put`（工具表 54 → 56） |

语义：**merge 写**（只写变化的键）、**mount 时读**、**800ms debounce 写**；不做实时镜像，
所以两个窗口不会互相抢焦点。当前同步 `activeTab`（6 个页签之一），子视图/偏好按需加键即可。

设计约束（`packages/core/src/ui-state.ts`）：

- 值必须可 JSON 序列化——`undefined` / 函数 / `NaN` 在写入时被丢弃，而不是让整次写失败；
- 整个文件超过 64 KB 直接拒绝写，避免别的 harness 读到一半的垃圾；
- 写入走同一个 `FileLock`，与 todos 共用一套跨进程互斥。

实测（本机，双向都验过）：

```
DSH PUT {activeTab:"trade"}            → ui-state.json 写入 source:"dsh"
Antigravity 侧 app_ui_state_get        → {"activeTab":"trade"}  source=dsh
Antigravity 侧 app_ui_state_put(layout)→ 文件 source:"antigravity"
DSH GET                                → {"activeTab":"layout"} source=antigravity
```

未同步（刻意）：滚动位置、输入框草稿、面板宽度/是否浮动（宿主所有，两边语义不同）。

## P3 客户端模块的取证方式

没有浏览器也能验一半：宿主侧有 `ClientModuleRegistry`（`ctx.get('clientModules')`），
`clientPath(id)` 指到客户端 bundle，`graph()` 就是页面启动时收到的 `window.__DSH_BOOT__`。
诊断路由 `GET /poe/api/client` 把它们打出来：

```json
{"clientPath":"E:\\worksrc\\poe-copilot\\packages\\dsh-bundle\\client.js",
 "bundle":{"bytes":4127,"hasTabKind":true,"hasSlotKey":true,"hasInjectBridge":true},
 "graphKeys":["rev","release","entries","batches"],"graphHasPoE":true}
```

`graphHasPoE: true` + bundle 内含 tab kind / slot key ⇒ 模块确实被编进了 boot graph，会送到页面。
**这不等于「用户看到了 tab」**：注册是否成功、chip 在 strip 里怎么排，仍要人眼确认一次。

## 还没做

- 「发到对话」(`mode:'prompt'`) 的端到端点击验证（机制与 context 相同，差一个变量）。
- `annotations` / `pinned-benchmarks` / `tree-scan` 仍是裸写（todos 与 ui-state 已加锁）。
- 布局同步目前只带 `activeTab`；子视图 / 货币偏好按需加键。

## 已补：原生 agent 工具（P4-1）

`ctx.tools.register` 了 11 条一等的 PoE 工具 + 1 条 `poe_copilot` 元工具（按名调用工具表里任意一条，
`app_*` 除外）。参数 schema 由 `toolInputJsonSchema()` 从**同一份 zod raw shape** 转成 JSON Schema，
所以 DSH agent 与 MCP 客户端看到的参数定义逐字一致，不会漂移。

之所以不全量注册 54 条：DSH 每一步请求都带工具 schema，54 条约等于把上下文预算再花一遍；
11 条覆盖诊断、待办、目标、PoB 实算、benchmark、身家、摊位、meta，长尾走元工具。

热重载：改完 `lib/host.js` 后 `plugin_manager set_plugin include:poe-copilot enabled:false → true`
即可重载该行（不必重启 dsh 进程）。
