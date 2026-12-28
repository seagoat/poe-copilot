

# PoE Build Copilot（`poe-copilot`）

[![DSH plugin](https://img.shields.io/badge/DSH-plugin-5b8def?style=flat-square)](https://github.com/seagoat/poe-copilot/blob/main/packages/dsh-bundle/package.json) [![MCP server](https://img.shields.io/badge/MCP-server-8a9bb9?style=flat-square)](https://github.com/seagoat/poe-trade-mcp) [![market index](https://img.shields.io/badge/DSH%20market-index-2ea043?style=flat-square)](https://raw.githubusercontent.com/seagoat/poe-copilot/main/market/index.json)
<!-- DSH-plugin-badge -->

流放之路（国服腾讯 + PoE2 WeGame）的构筑副驾：**游戏无关的诊断内核 + 传输无关的 runtime + 每个宿主一套 UI**。
同一套数据与工具，跑在 DSH 侧边栏、Antigravity 插件和独立网页里。

- 本地快照：角色 / 装备 / 背包 / 全部仓库页 / 天赋树 / 宝石
- 硬规则诊断：抗性缺口、宝石、药剂、装备槽位、大件路线
- 真实 PoB 实算：ΔDPS / ΔEHP / 物理一击线 / 四抗（PoB1 + PoB2）
- 仓库 1:1 可视化（仓库 / 背包 / 纸娃娃）与物品估价、标注、市集在售
- 历史曲线：身家（D/C）、天赋点、宝石数、DPS/EHP、抗性，按快照累积
- 待办与决策记录：诊断缺口自动生成待办，聊天建议落库可追溯

## 快速安装

前置：**Node ≥ 22**、**pnpm**、**git**。PoE1 抓取在任何平台都能跑（用便携 PowerShell），
**但 PoB 实算/天赋扫描只有 Windows 支持**（见下方平台支持表）。

```powershell
git clone https://github.com/seagoat/poe-copilot.git
cd poe-copilot
pnpm install
pnpm build
node scripts/bootstrap-repos.mjs   # 下载 5 个预编译 MCP/管线（约 10 秒，无需编译）
node scripts/doctor.mjs
```

`bootstrap-repos.mjs` 把 commit 钉死的**预编译产物**下载到 `~/.poe-copilot/repos`
（每个 MCP 仓库的 `release/` 都是单文件 bundle，不含依赖、不需要构建），并把路径写进
`~/.poe-copilot/config.json`。所有组件都从该配置解析路径，环境变量优先：
`POE_COPILOT_HOME` / `POE1CN_ROOT` / `POB_DIR` / `POB2_DIR`。

第一次使用还差两件事：

1. **登录态（必需）**：浏览器登录 <https://poe.game.qq.com>，F12 → Cookies 复制 `POESESSID`，
   粘贴到面板「更新登录态」页（只写本机 `session.txt`，不进对话、不上传）。之后可跑
   `node scripts/doctor.mjs` 检查。
2. **PoB（可选，实算需要，仅 Windows）**：

```bash
node scripts/install-pob.mjs           # 自动下载 PoB1(624MB 源码) + PoB2(365MB 源码) 并写配置
node scripts/install-pob.mjs --game poe2
node scripts/install-pob.mjs --check   # 只看当前装了没
node scripts/install-pob.mjs --game poe1 --from D:/PoeCharm/PathOfBuildingCommunity-Portable
```

脚本下载的是官方 release 的**源码包**（GUI 便携包没有 `src/HeadlessWrapper.lua`，不能用于实算），
解压到 `~/.poe-copilot/pob/poe1|poe2`，并写入 home config 的 `pobDir` / `pob2Dir` /
`treeDataDir` / `poe2.treeDataDir`；PoE1 还会拉取 PoeCharm 的 zh-rCN 中文→英文表。

**平台支持**：

| 平台 | PoB 实算 / 天赋扫描 | 抓取 / 市集 / 估价 / poe.ninja / 诊断 / 历史 |
|---|---|---|
| Windows | ✅ 完整支持（`install-pob.mjs` 一键装） | ✅ |
| Linux / macOS | ❌ 不支持（官方只有 Windows 构建，缺 `lua-utf8` 等原生模块） | ✅ （PoE1 用便携 pwsh） |

Linux / macOS 想用 PoB 实算只有两条路：wine/Lutris 跑 Windows 版，或把 PoB 计算留在 Windows 机器上。

然后按宿主安装：

| 宿主 | 安装方式 |
|---|---|
| **DSH** | 本仓库同时是一个 **DSH 插件包**（`packages/dsh-bundle`，含 `dsh.bundle.patch` 与 `dsh.client` 声明，发布名 `poe-copilot-dsh`）：Plugins → Install from local directory → 选 `packages/dsh-bundle`；或在 Settings 添加插件市场索引 `https://raw.githubusercontent.com/seagoat/poe-copilot/main/market/index.json`（Discover 里一键安装 `poe-copilot-dsh`）。新版 DSH 自带 Computer Use（`cua_run_code`）时，插件会注册运行时技能 **`poe-desktop-operator`**：可配合 PoE 工具操作市集网页/摊位/游戏界面做只读核对；发 whisper、改价、交易等需逐次确认，禁止自动化刷图/按键脚本 |
| **Antigravity** | `node scripts/install-antigravity-plugin.mjs --install`，或 `/plugin` → Install from local directory → 选 `plugin/` |
| **独立网页** | `pnpm start:standalone` → <http://127.0.0.1:4719/> |

> 网络必须能访问 `poe.game.qq.com`。历史快照只能从安装后开始累积，脚本无法重建过去的数据。

**装备升级量化评估（F-014）**：`evaluate_gear_candidates` 把市集候选（或显式 `variants`，可一次换多个部位的组合）替换到**当前整套 build** 上做 PoB 前后实算，返回 DPS / EHP / 物理承伤 / 生命·ES / 抗性上限 / 属性需求等多维百分比变化、真实市集成本与「综合分/神圣石」、按目标策略（DPS 向 / 肉度向 / 均衡 / 补抗 / 补属性 / 性价比）加权的排序和推荐重点；低于阈值（默认综合 +2%）、跌破抗性上限、属性不满足、被压制或近似重复的候选会被剔除并说明原因，默认最多列 8 条而不是只推三条。配套标准流程/模板见 DSH 运行时技能 `poe-gear-eval`。PoE2 市集挂单自动转 PoB2 物品文本（`poe2_trade_item_pob_text`）；PoE1 请传英文 `itemText` 的 variants。

### 非 Windows 主机（Linux / macOS）

管线是按 Windows PowerShell 5.1 写的，但它依赖的东西都能在别处满足：PowerShell 7 有便携版，
唯一 Windows 特有的一处只是 HTTP 客户端叫 `curl.exe`（软链接即可）。所以抓取、登录态验证、
报告、PoB 导出、书签包导入在 Linux / macOS 上同样可用：

```bash
node scripts/install-pwsh.mjs    # 便携 pwsh → ~/.poe-copilot/tools/pwsh，并建 curl.exe 垫片（无需 root）
node scripts/doctor.mjs          # 应显示「PoE1 抓取/导入 — …/tools/pwsh/pwsh（+ …/tools/bin/curl.exe 垫片）」
```

DSH 插件会自动把垫片目录加进子进程 `PATH`、并把 `POE1CN_PS` 指向该 pwsh，无需手工配置；
`POE_PWSH=/path/to/pwsh` 可以覆盖。

**PoB 实算 / 天赋扫描不在这张平台上支持**：Path of Building 官方只发布 Windows 构建，Linux/macOS
下即使自己拿源码 + LuaJIT 也只能让引擎启动，加载 build 时缺 `lua-utf8`/re2 等原生模块（已实测）。
需要 PoB 数值时，请在 Windows 机器上装（`node scripts/install-pob.mjs`）并把结果对照使用；
没有 PoB 不影响抓取、市集、行情、诊断与历史曲线。

## 架构概览

- `packages/core`：游戏无关模型（`CharacterSnapshot` / `BuildGoalSpec` / `DiagnosticReport` / `TodoItem` / `TradeSearchResult` / `AppraisalResult`）、双读兼容层（`structuredContent ?? JSON.parse(content[0].text)`）、硬规则诊断、快照绑定的 TODO 持久化。
- `packages/runtime`：**传输无关**的编排核心 —— `CopilotRuntime`（上游 MCP hub、快照、目标、待办、估值缓存、dashboard 组装）、唯一工具表 `defineCopilotTools(registrar, runtime)`、共享 home 配置解析（`home.ts`）。
- `packages/server`：MCP（stdio）传输壳 —— 把 runtime 工具表接到 `McpServer`，并暴露 MCP App 资源 `ui://poe-copilot/app.html`（Antigravity 用这个）。
- `packages/ui`：React + Vite + `@modelcontextprotocol/ext-apps` 单文件 MCP App；宿主差异收敛在 `CopilotTransport`（Antigravity = ext-apps，DSH = HTTP，standalone = 本地 HTTP）。
- `packages/dsh-bundle`：DSH 原生侧边栏插件（一个 tab + `/poe/api/*` 路由 + 11 个原生 agent 工具）。
- `packages/standalone`：独立 HTTP 宿主，自带外壳页面（面板 / 对话 / 历史三个路由）与可选的 LLM 对话回路。
- `goals/`：`build-goal.yaml` 模板（PoE1 S31 与 PoE2）。
- `plugin/`：Antigravity 插件目录（`plugin.json` / `mcp_config.json` / `skills/` / `rules/` / `assets/`）。
- `release/dsh-bundle/`：无依赖的发布产物（市场索引安装用）。
- `scripts/setup.mjs` / `doctor.mjs` / `release-dsh-bundle.mjs` / `gen-market-index.mjs` / `install-antigravity-plugin.mjs`。

上游 MCP 服务器（各自独立仓库，由 `bootstrap-repos.mjs` 下载预编译发布包）：

- [poe-character-mcp](https://github.com/seagoat/poe-character-mcp)：角色 / 仓库 / 历史 / warehouse SQL（PoE1 + PoE2）
- [poe-trade-mcp](https://github.com/seagoat/poe-trade-mcp)：国服市集搜索、个人摊位、物品估价
- [pob-calc-mcp](https://github.com/seagoat/pob-calc-mcp)：无头 PoB1 / PoB2 实算（常驻 LuaJIT worker）
- [poe-ninja-mcp](https://github.com/seagoat/poe-ninja-mcp)：poe.ninja 元数据与参考系
- [poe1cn-pipeline](https://github.com/seagoat/poe1cn-pipeline)：PoE1 国服数据管线（PowerShell：登录态 → 抓取 → 快照 → 报告 → PoB 导出 → warehouse）

## 常用命令

```powershell
pnpm build          # core / runtime / ui / server / dsh-bundle / standalone
pnpm test           # core + runtime 单元测试
pnpm typecheck      # 全仓类型检查
pnpm start:standalone   # 已构建后直接起独立网页 http://127.0.0.1:4719/
node scripts/doctor.mjs # 体检：配置 / MCP 入口 / 管线 / 登录态 / 数据 / PoB / UI
```

## 数据与隐私

- `POESESSID` 只写本机 `session.txt`，不经过对话、不进日志、不进任何工具参数。
- 快照、warehouse、报告、PoB 导出都在本地 `~/.poe-copilot`（或你指定的 `pipelineRoot/data`），不随仓库分发。
- 本仓库只包含代码；`.gitignore` 排除 `session.txt`、`data/`、`*.db`、构建产物与本机配置。

## 许可

MIT
