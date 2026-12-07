# 发布计划（Publishing plan）

目标：把本机这套 PoE Copilot 变成可发布、可被别人安装的包，同时把「本地状态」隔离出去。

状态：**决策已定，发布前改造进行中**（2026-12-07）。本文档是唯一事实来源，改动请同步这里。

## 已定决策

| 事项 | 决定 |
|---|---|
| 仓库形态 | **混合**：`poe-copilot` 单仓（core/runtime/ui/server/dsh-bundle/standalone）+ 4 个 MCP 各自独立仓 |
| 分发 | **GitHub + 本地目录安装**（暂不发 npm） |
| 许可 | MIT |
| PoE1 CN 数据管线 | **单独建仓（只脚本，data/ 忽略）** |

## 仓库清单

| 目录 | 仓库 | 内容 | 可发布形态 |
|---|---|---|---|
| `E:\worksrc\poe-copilot` | [seagoat/poe-copilot](https://github.com/seagoat/poe-copilot) | core / runtime / ui / MCP App server / DSH bundle / standalone | 源码 + 本地目录安装 |
| `E:\worksrc\...\poe-character-mcp` | [seagoat/poe-character-mcp](https://github.com/seagoat/poe-character-mcp) | 角色/仓库/历史 MCP（PoE1+PoE2） | 源码 + `node src/index.mjs` |
| `E:\worksrc\poe-trade-mcp` | [seagoat/poe-trade-mcp](https://github.com/seagoat/poe-trade-mcp) | 交易/估价 MCP | 源码 + bin |
| `E:\worksrc\pob-calc-mcp` | [seagoat/pob-calc-mcp](https://github.com/seagoat/pob-calc-mcp) | PoB1/PoB2 headless 实算 MCP | 源码 + bin |
| `E:\worksrc\poe-ninja-mcp` | [seagoat/poe-ninja-mcp](https://github.com/seagoat/poe-ninja-mcp) | poe.ninja 元数据/参考系 MCP | 源码 + bin |
| `E:\worksrc\...\poe1_cn` | [seagoat/poe1cn-pipeline](https://github.com/seagoat/poe1cn-pipeline) | PowerShell 数据管线（脚本 ~2MB；`data/` 153MB 忽略） | 只发脚本，`data/` 全 ignore |

已推送（2026-12-07）：6 个仓库均为 public，分支 `main`。


## 绝不应进入任何包的本地状态

- `session.txt`（POESESSID，账号级凭证）
- `data/raw`、`data/snapshots`、`data/warehouse/*.db|*.jsonl`、`data/failed`、`data/incoming`、`data/history`
- PoB 安装目录、PoB 导出 XML（`pob/*.xml`）
- `~/.dsh/.credentials.yaml`、Antigravity 的 `plugin_data`
- `.data/`、`cache/`、`dist/`、`node_modules/`

## 发布前必须做的代码改造

1. **去掉硬编码绝对路径**（目前 `packages/dsh-bundle/cordis.patch.yml`、`packages/standalone/config.json`、`pob-calc-mcp/src/config.ts`、`poe-character-mcp/src/config.mjs` 都有 `E:/…`、`D:/…`、`C:/Users/Brian/…`）：
   - 默认值由**包自身位置**推导（repo root = packageDir/../..）+ 数据目录默认 `$DSH_HOME/poe-copilot`（DSH）或 `~/.poe-copilot`（standalone/MCP）
   - 所有外部依赖（MCP 入口路径、pipelineRoot、PoB 目录）都能用 env 覆盖
2. **`scripts/doctor.mjs`**：检查 node/pnpm、MCP 入口是否存在、pipelineRoot 是否可读、PoB 目录是否可用、session 状态；输出缺什么、怎么配。
3. **`scripts/install-antigravity-plugin.mjs`**：生成/安装 Antigravity 插件目录（`.agents/plugins/poe-copilot/` 或用户指定位置），写 `plugin.json` + `mcp_config.json`（4 个 MCP server 的 stdio 配置），打印安装后验证步骤。
4. **`scripts/install-dsh-bundle.mjs`**（可选）：用 `plugin_manager install_bundle` 之外的 fallback 方式装本地目录；推荐用户直接用 DSH 的 Plugins 页安装目录。
5. **DSH bundle 元数据**：`locale/*.json` 的 `meta.title/description/detail`、`icon.svg`、`files` 已基本具备，发布前补齐英文标题 + 细节文档（`docs/DETAIL.md`）。
6. **MCP package.json 补齐**：`files`、`prepare`（tsc build）、`private` 按需保留、版本号语义化。

## 安装形态（发布后用户视角）

### DSH

```bash
git clone https://github.com/<you>/poe-copilot.git
cd poe-copilot && pnpm install && pnpm build
# DSH → Plugins → Install from local directory → 选 packages/dsh-bundle
```

或（npm 发布后）`plugin_manager` `install_bundle` 指向 npm 包名。DSH 的「tag」= 包的 semver 版本 + git tag（`v0.1.0`），没有额外 tag 要求。

### Antigravity

```bash
git clone https://github.com/<you>/poe-copilot.git
cd poe-copilot && pnpm install && pnpm build
node scripts/install-antigravity-plugin.mjs
# Antigravity → /plugin → Install from local directory
```

Antigravity 插件是一个目录：`plugin.json`（必填 name/description）+ `mcp_config.json`（`mcpServers`，stdio 用 `command/args/env`），可选 `skills/`、`hooks.json`。官方 Marketplace 是 Google 精选，不能自助上架，所以发布 = GitHub 仓库 + 本地目录安装。

## 本地依赖怎么处理

### PoB（PoB1 / PoB2）

**不 vendor 源码**。`pob-calc-mcp` 已经会探测 `PathOfBuildingCommunity/PathOfBuilding`（源码 checkout）、`PoeCharm/PathOfBuildingCommunity-Portable`（便携版）和 PoE2 对应目录。

用户可选：
- **推荐**：装 [PoeCharm 便携版](https://github.com/PoeCharm/PoeCharm)（自带 LuaJIT + TreeData，开箱即用）
- 或者：`git clone https://github.com/PathOfBuildingCommunity/PathOfBuilding`，并把 `POB_DIR` 指过去（需要 LuaJIT 运行环境 + TreeData）
- PoE2：`https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2`，`POB2_DIR`

新增 env：`POB_DIR`、`POB2_DIR`、`POB_TRANSLATE_ZH_DIR`、`POB_PYTHON_EXE`（已有部分），`doctor` 会检查。

### PoE1 CN 数据管线

`poe1_cn` 目录是**脚本 + 本地缓存数据**：
- 脚本（~2.1MB）：`PoE1CN.ps1` + `lib/*.ps1`（Api/BrowserImport/PoB/Query/Report/Store/Translate/Util/Warehouse）—— 负责登录态、抓角色/仓库 JSON、归一化快照、生成 HTML 报告与 PoB XML、维护 warehouse SQLite
- 数据（153MB，gitignore）：`data/snapshots`、`data/raw`、`data/warehouse`、`data/failed`、`data/history`
- **决定：单独建仓，只提交脚本**；`data/`、`logs/`、`reports/`、`pob/*.xml`、`session.txt`、`config.json` 全部忽略，仓库自带 `config.example.json`。
- 已初始化本地仓库：63 个跟踪文件，测试 fixture 里的真实账号/角色名已替换为占位符。

### 缓存能重建吗？需要什么？

能重建的前提是**国服账号的登录态（POESESSID）+ 能访问 `poe.game.qq.com` 的网络**：

| 数据 | 能否重建 | 说明 |
|---|---|---|
| `data/raw` / `data/snapshots` | ⚠️ 只能重建「当前」 | 脚本抓的是此刻的角色/仓库；**过去的快照无法重建** |
| `data/warehouse`（SQLite/JSONL） | ✅ | 用 `tools/warehouse_db.py --rebuild` 从快照数据重建 |
| `data/translate` 翻译表 | ✅ | 官方接口下载，或退回本地 PoB CSV |
| `data/history` | ✅ 取决于快照 | 有快照就能重算 |
| `session.txt` | ❌ | 必须用户手动从浏览器 F12 复制 |
| PoB 导出 XML | ✅ | 需要本地 PoB 安装 |

> 需要的「账号」是**腾讯国服游戏账号的登录 cookie**，不是 GitHub/npm/LLM 账号；需要的「网络」是能访问 `poe.game.qq.com`（国服）以及可选的 `poecdn`/`poe.ninja`/WeGame。海外网络可能因地区限制无法登录国服。


### 管线由谁调用

```
DSH / Antigravity / standalone 面板
   → poe-copilot runtime（upstream MCP hub）
      → poe-character-mcp（stdio MCP）
         → spawn powershell PoE1CN.ps1 <verb>   （cwd = pipelineRoot）
            verb: fetch | report | pob | import | validate | sync-translate
```

- **主要程序化消费者**：`poe-character-mcp/src/ps.mjs`（`runPipeline`）。
- **人类消费者**：管线自带的 `.bat`（一键更新并打开报告 / 打开工具 / 生成并打开 PoB 构建）。
- 结论：**独立仓库**（已建 `seagoat/poe1cn-pipeline`），character-mcp 通过 `pipelineRoot`/`POE1CN_ROOT` 指向它；`doctor` 脚本负责检查并在缺失时提示 `git clone`。
  - 不并入 character-mcp 的理由：管线本身可独立使用（bat/GUI）、有自己的测试与文档；并入会让 MCP 包背上 153MB 数据与 14MB 测试夹具。

### DSH 的「tag」要求

DSH 没有官方市场管理插件，但支持**自定义 plugin market index**（Settings → 插件市场索引 URL）。index 里 Git 来源的版本必须用 **commit-pinned** 安装目标：
`git+https://github.com/seagoat/poe-copilot#<commit-sha>`（或语义化版本），这样安装可复现。
计划：在 `poe-copilot` 仓库生成 `market/index.json`（用 `@deepseek-ai/dsh-plugin-market-index` 校验），用户把 raw URL 加进 DSH 索引即可在 Discover 里安装。

