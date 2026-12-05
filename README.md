# PoE Build Copilot (`poe-copilot`)

PoE1 + PoE2 通用角色构筑优化闭环（Phase 1）：游戏无关诊断内核 + 混合汇总型 MCP Server + Antigravity 侧边栏 MCP App。

## 架构概览

- `packages/core`：游戏无关模型（`CharacterSnapshot` / `BuildGoalSpec` / `DiagnosticReport` / `TodoItem` / `TradeSearchResult` / `AppraisalResult`）、ADR-04 双读兼容层（`structuredContent ?? JSON.parse(content[0].text)`）、硬规则诊断引擎与快照绑定 TODO 持久化。
- `packages/server`：混合汇总型 MCP Server（`@modelcontextprotocol/sdk`），懒加载直连三套上游 stdio MCP：
  - `poe-character-mcp`（PoE1 + PoE2 WeGame 角色/装备/天赋/快照）
  - `poe-trade-mcp`（PoE1 + PoE2 国服网页市集搜索）
  - `poe-appraisal-mcp`（PoE1 物品行情估价；与 `poe-trade-mcp` **共享同一把单飞串行限流锁**，严守国服 `3 req/5s`）
- `packages/ui`：React + Vite + `@modelcontextprotocol/ext-apps` 单文件 MCP App（`ui://poe-copilot/app.html`，支持 `aux_pane` 侧边栏实时联动与 `global` 全屏视图）。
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
```

Unix / macOS 等价脚本：`./scripts/build.sh`、`./scripts/selftest.sh`、`./scripts/install-plugin.sh`。

## 阶段状态

- **Phase 1（当前）**：骨架 + 硬规则诊断 + 侧边栏 MCP App + PoE1/PoE2 读侧冒烟 + `poe_appraisal` 共享串行锁接入。
- **Phase 2（规划）**：独立仓 `E:\worksrc\pob-calc-mcp`（常驻 LuaJIT Worker 池）接入精确 `ΔDPS / ΔEHP / ΔMaxHit`。
