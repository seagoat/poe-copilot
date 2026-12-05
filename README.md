# PoE Build Copilot (`poe-copilot`)

PoE1 + PoE2 通用角色构筑优化闭环：游戏无关诊断内核 + 传输无关 runtime + 每 harness 一套 UI 层。

## 架构概览

- `packages/core`：游戏无关模型（`CharacterSnapshot` / `BuildGoalSpec` / `DiagnosticReport` / `TodoItem` / `TradeSearchResult` / `AppraisalResult`）、ADR-04 双读兼容层（`structuredContent ?? JSON.parse(content[0].text)`）、硬规则诊断引擎与快照绑定 TODO 持久化。
- `packages/runtime`：**传输无关**的编排核心 —— `CopilotRuntime`（上游 MCP hub、快照/目标/待办/估价缓存、dashboard 组装）+ **唯一一份工具表** `defineCopilotTools(registrar, runtime)`。任何宿主实现 `ToolRegistrar` 就拿到全部 54 个工具；本包不认识 MCP 传输，也不认识任何 UI。
  - 上游 hub 懒连接三套 stdio MCP：`poe-character-mcp`（PoE1 + PoE2 WeGame）、`poe-trade-mcp`（国服网页市集）、`poe-appraisal-mcp`（估价，与 trade **共享同一把单飞串行限流锁**，严守国服 `3 req/5s`），另接 `pob-calc-mcp`（真实 ΔDPS/ΔEHP）与 `poe-ninja-mcp`。
- `packages/server`：**MCP (stdio) 传输壳** —— 把 runtime 的工具表接到 `McpServer`，并发布 MCP App 资源（`ui://poe-copilot/app.html`）。
- `packages/ui`：React + Vite + `@modelcontextprotocol/ext-apps` 单文件 MCP App（`aux_pane` 侧边栏实时联动 + `global` 全屏）。宿主耦合收敛在 `CopilotTransport`：Antigravity 走 ext-apps，DSH 走 HTTP。
- `goals/`：样板 `build-goal.yaml`（PoE1 S31 `s31-sigua.yaml` 与 PoE2 `poe2-huangguabu.yaml`）。
- `plugin/`：Antigravity 插件包（`plugin.json` / `mcp_config.json` / `assets/logo.svg` / `skills/` / `rules/`）。

## 常用命令（Windows PowerShell）

```powershell
# 1. 构建并运行单元测试
.\scripts\build.ps1

# 2. 实机冒烟（验证 PoE1 + PoE2 读取、硬规则诊断与上游三 MCP 连通性）
.\scripts\selftest.ps1

# 3. 安装/同步 Antigravity 本地插件到 ~/.gemini/config/plugins/poe-copilot
.\scripts\install-plugin.ps1

# 4. 构建 DSH bundle（host 半边打包成单文件 lib/host.js）
pnpm build:dsh
#    安装进 DSH profile（一次性；之后改代码只需重建 + 刷新页面）：
#    plugin_manager install_bundle，target = E:\worksrc\poe-copilot\packages\dsh-bundle
```

Unix / macOS 等价脚本：`./scripts/build.sh`、`./scripts/selftest.sh`、`./scripts/install-plugin.sh`。

## 两个 harness

| | Antigravity | DSH |
| --- | --- | --- |
| 入口 | `plugin/mcp_config.json` → `packages/server/dist/index.js`（stdio MCP） | `packages/dsh-bundle`（Host 路由 + 原生侧边栏 tab） |
| UI | MCP App（`ui://` + `aux_pane`，ext-apps postMessage） | 右侧栏 tab，iframe `GET /poe/app` |
| 工具执行 | MCP `callServerTool` | `POST /poe/api/call` |
| 共享 | `packages/runtime` 的 `defineCopilotTools`（唯一工具表）与 `.data` | 同左 |

细节见 `packages/dsh-bundle/docs/DETAIL.md`。

## 阶段状态

- **Phase 1**：骨架 + 硬规则诊断 + 侧边栏 MCP App + PoE1/PoE2 读侧冒烟 + `poe_appraisal` 共享串行锁接入。
- **Phase 2**：独立仓 `E:\worksrc\pob-calc-mcp`（常驻 LuaJIT Worker 池）接入精确 `ΔDPS / ΔEHP / ΔMaxHit`。
- **Phase 3（进行中）**：runtime / MCP 传输 / UI 宿主解耦 —— Antigravity 与 DSH 共用一份工具表与一份视图源码。
