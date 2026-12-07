# PoE Build Copilot (`poe-copilot`)

PoE1 + PoE2 通用角色构筑优化闭环：游戏无关诊断内核 + 传输无关 runtime + 每 harness 一套 UI 层。

## 快速安装（别人怎么用）

前置：Windows + **Node ≥ 22** + **pnpm** + **git**（PowerShell 5.1 自带即可）。

```powershell
git clone https://github.com/seagoat/poe-copilot.git
cd poe-copilot
pnpm install
pnpm build
node scripts/setup.mjs   # 克隆 4 个 MCP + PoE1 管线到 ~/.poe-copilot/repos，写配置，跑 doctor
```

第一次使用只差两件事：

1. **登录态**：浏览器登录 <https://poe.game.qq.com>，F12 → Cookies 复制 `POESESSID`，粘到面板「更新登录态」页（只写本机 `session.txt`）。之后运行 `node scripts/doctor.mjs` 检查。
2. **PoB（可选，实算需要）**：装 PoeCharm 便携版，或在 `~/.poe-copilot/config.json` 里设 `pobDir`。

然后按宿主二选一：

- **DSH**：Plugins → Install from local directory → 选 `packages/dsh-bundle`（或 Settings 里加市场索引
  `https://raw.githubusercontent.com/seagoat/poe-copilot/main/market/index.json`）。
- **Antigravity**：`node scripts/install-antigravity-plugin.mjs --install`，或 `/plugin` → Install from local directory → 选 `plugin/`。
- **独立网页**：`pnpm start:standalone` → <http://127.0.0.1:4719/>。

> 需要网络能访问 `poe.game.qq.com`（国服）。历史快照只能从安装后开始积累，脚本无法重建你过去的数据。
PoE1 + PoE2 閫氱敤瑙掕壊鏋勭瓚浼樺寲闂幆锛氭父鎴忔棤鍏宠瘖鏂唴鏍?+ 浼犺緭鏃犲叧 runtime + 姣?harness 涓€濂?UI 灞傘€?
## 鏋舵瀯姒傝

- `packages/core`锛氭父鎴忔棤鍏虫ā鍨嬶紙`CharacterSnapshot` / `BuildGoalSpec` / `DiagnosticReport` / `TodoItem` / `TradeSearchResult` / `AppraisalResult`锛夈€丄DR-04 鍙岃鍏煎灞傦紙`structuredContent ?? JSON.parse(content[0].text)`锛夈€佺‖瑙勫垯璇婃柇寮曟搸涓庡揩鐓х粦瀹?TODO 鎸佷箙鍖栥€?- `packages/runtime`锛?*浼犺緭鏃犲叧**鐨勭紪鎺掓牳蹇?鈥斺€?`CopilotRuntime`锛堜笂娓?MCP hub銆佸揩鐓?鐩爣/寰呭姙/浼颁环缂撳瓨銆乨ashboard 缁勮锛? **鍞竴涓€浠藉伐鍏疯〃** `defineCopilotTools(registrar, runtime)`銆備换浣曞涓诲疄鐜?`ToolRegistrar` 灏辨嬁鍒板叏閮?54 涓伐鍏凤紱鏈寘涓嶈璇?MCP 浼犺緭锛屼篃涓嶈璇嗕换浣?UI銆?  - 涓婃父 hub 鎳掕繛鎺ヤ笁濂?stdio MCP锛歚poe-character-mcp`锛圥oE1 + PoE2 WeGame锛夈€乣poe-trade-mcp`锛堝浗鏈嶇綉椤靛競闆嗭級銆乣poe-appraisal-mcp`锛堜及浠凤紝涓?trade **鍏变韩鍚屼竴鎶婂崟椋炰覆琛岄檺娴侀攣**锛屼弗瀹堝浗鏈?`3 req/5s`锛夛紝鍙︽帴 `pob-calc-mcp`锛堢湡瀹?螖DPS/螖EHP锛変笌 `poe-ninja-mcp`銆?- `packages/server`锛?*MCP (stdio) 浼犺緭澹?* 鈥斺€?鎶?runtime 鐨勫伐鍏疯〃鎺ュ埌 `McpServer`锛屽苟鍙戝竷 MCP App 璧勬簮锛坄ui://poe-copilot/app.html`锛夈€?- `packages/ui`锛歊eact + Vite + `@modelcontextprotocol/ext-apps` 鍗曟枃浠?MCP App锛坄aux_pane` 渚ц竟鏍忓疄鏃惰仈鍔?+ `global` 鍏ㄥ睆锛夈€傚涓昏€﹀悎鏀舵暃鍦?`CopilotTransport`锛欰ntigravity 璧?ext-apps锛孌SH 璧?HTTP銆?- `goals/`锛氭牱鏉?`build-goal.yaml`锛圥oE1 S31 `s31-sigua.yaml` 涓?PoE2 `poe2-huangguabu.yaml`锛夈€?- `plugin/`锛欰ntigravity 鎻掍欢鍖咃紙`plugin.json` / `mcp_config.json` / `assets/logo.svg` / `skills/` / `rules/`锛夈€?
## 甯哥敤鍛戒护锛圵indows PowerShell锛?
```powershell
# 1. 鏋勫缓骞惰繍琛屽崟鍏冩祴璇?.\scripts\build.ps1

# 2. 瀹炴満鍐掔儫锛堥獙璇?PoE1 + PoE2 璇诲彇銆佺‖瑙勫垯璇婃柇涓庝笂娓镐笁 MCP 杩為€氭€э級
.\scripts\selftest.ps1

# 3. 瀹夎/鍚屾 Antigravity 鏈湴鎻掍欢鍒?~/.gemini/config/plugins/poe-copilot
.\scripts\install-plugin.ps1

# 4. 鏋勫缓 DSH bundle锛坔ost 鍗婅竟鎵撳寘鎴愬崟鏂囦欢 lib/host.js锛?pnpm build:dsh
#    瀹夎杩?DSH profile锛堜竴娆℃€э紱涔嬪悗鏀逛唬鐮佸彧闇€閲嶅缓 + 鍒锋柊椤甸潰锛夛細
#    plugin_manager install_bundle锛宼arget = E:\worksrc\poe-copilot\packages\dsh-bundle
```

Unix / macOS 绛変环鑴氭湰锛歚./scripts/build.sh`銆乣./scripts/selftest.sh`銆乣./scripts/install-plugin.sh`銆?
## 涓や釜 harness

| | Antigravity | DSH |
| --- | --- | --- |
| 鍏ュ彛 | `plugin/mcp_config.json` 鈫?`packages/server/dist/index.js`锛坰tdio MCP锛?| `packages/dsh-bundle`锛圚ost 璺敱 + 鍘熺敓渚ц竟鏍?tab锛?|
| UI | MCP App锛坄ui://` + `aux_pane`锛宔xt-apps postMessage锛?| 鍙充晶鏍?tab锛宨frame `GET /poe/app` |
| 宸ュ叿鎵ц | MCP `callServerTool` | `POST /poe/api/call` |
| 鍏变韩 | `packages/runtime` 鐨?`defineCopilotTools`锛堝敮涓€宸ュ叿琛級涓?`.data` | 鍚屽乏 |

缁嗚妭瑙?`packages/dsh-bundle/docs/DETAIL.md`銆?
## 闃舵鐘舵€?
- **Phase 1**锛氶鏋?+ 纭鍒欒瘖鏂?+ 渚ц竟鏍?MCP App + PoE1/PoE2 璇讳晶鍐掔儫 + `poe_appraisal` 鍏变韩涓茶閿佹帴鍏ャ€?- **Phase 2**锛氱嫭绔嬩粨 `E:\worksrc\pob-calc-mcp`锛堝父椹?LuaJIT Worker 姹狅級鎺ュ叆绮剧‘ `螖DPS / 螖EHP / 螖MaxHit`銆?- **Phase 3锛堣繘琛屼腑锛?*锛歳untime / MCP 浼犺緭 / UI 瀹夸富瑙ｈ€?鈥斺€?Antigravity 涓?DSH 鍏辩敤涓€浠藉伐鍏疯〃涓庝竴浠借鍥炬簮鐮併€?