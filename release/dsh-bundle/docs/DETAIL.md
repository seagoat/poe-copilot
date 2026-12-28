![PoE Copilot 面板（DSH 右侧栏）](screenshots/hero.jpg)

# PoE 构筑 Copilot

PoE1 + PoE2 的构筑副驾，装在 **DSH 右侧栏**里：抓取本地快照、跑真实 PoB 计算、诊断缺口、维护待办、看仓库布局、查价与历史曲线。同一个 runtime 同时供三个宿主使用——DSH 右侧栏、Antigravity 侧边栏 MCP App、独立网页版，所以面板、DSH agent、Antigravity agent 对同一个工具的理解永远一致。

## 六个工作区

### 角色总览

当前角色 / 等级 / 升华 / 所属赛季 / 生效的 `build-goal.yaml` 一眼可见；四抗（PoB 实算来源标注）、生命、护甲、闪避、EHP、物理最大承伤、精魂；PoE2 额外接 WeGame 官方面板数值（生命/法力/闪避/四抗/精魂/稀有度/移速/属性/技能面板 DPS），并显示「参照检查」：参照 BD 的赛季、主技能是否与当前实际一致。顶部还能切换 PoE1/PoE2、抓新快照、导出分享页。

### 参考系（校准）
![参考系与参考 BD](screenshots/benchmark.jpg)

先对参照，再谈配装。poe.ninja 实时大盘（整个联盟 / 同升华 / 同主技能分布、趋势），pobb.in / 本地 XML / 代码 导入参考 BD，挑一个 pin 成「主路线」；新版本会检查**同赛季、同升华、同主技能**，不匹配会直接标红提示，避免拿榴弹 BD 给烈焰爆破角色开药方。

### 诊断缺口
![诊断缺口与 PoB 实算](screenshots/diagnostics.jpg)

硬规则缺口（抗性、生存、宝石等级/品质、装备槽）之外，重点是 **PoB 实时计算**：换装模拟（原地加减词缀看 ΔDPS/ΔEHP/ΔMaxHit）、天赋树扫描（1~4 点内可达的强力 Notable / Keystone、可安全移除的低价值点），结果带 Δ 值，直接回答「这件装备值不值得换」。

### 待办
![待办清单](screenshots/todos.jpg)

待办绑定快照：缺口自动生成、每个新快照自动复核是否已解决；也可以手动加（含成本/预期收益/验证方式），按 P0/P1/P2 排序，历史缺口留在「结构化待办」里可追溯。

### 装备与布局
![1:1 仓库与装备布局](screenshots/layout.jpg)

1:1 真实格子还原（PoE1 仓库 12×12、特殊页签用自己的坐标；装备 + 背包也在同一块画布上），按位置/稀有度筛选、点格子看完整词缀、直接进价或加进市集搜索；切换页签可对照游戏内实际方位。

### 历史曲线
![身家与 PoB 指标曲线](screenshots/history.jpg)

跨快照追踪身家（神圣石/混沌石/崇高石）、天赋点数、装备数，以及 PoB 实算的 DPS、总 EHP、物理最大承伤、生命+护盾、三抗/混沌抗；PoE2 额外显示赛季神圣石 / 崇高石，旧快照没有记录时用实时值补一个最新点并标注来源。

## 数据从哪来

| 数据 | 来源 |
| --- | --- |
| 角色 / 装备 / 仓库快照 | `poe-character-mcp`（PoE1 走官方 API + 本地仓，PoE2 走 WeGame 分享链接） |
| PoB 实算（DPS/EHP/抗性/换装模拟/天赋扫描） | `pob-calc-mcp`（本地 PoB / PoB2，**仅 Windows**） |
| 市集搜索、价格 | `poe-trade-mcp`（国服 trade，限速串行队列） |
| 物品估价 | `poe-appraisal-mcp`（同基底分层池 + 词缀价格敏感度） |

面板只读、不碰游戏客户端；点「刷新」重新抓一份快照，所有缺口/曲线随之更新。

首次安装还需要 PoB 实算引擎：`node scripts/install-pob.mjs` 会自动下载官方 PoB1/PoB2 源码包并写好配置（**仅 Windows**：官方 PoB 只有 Windows 构建，Linux/macOS 缺 `lua-utf8` 等原生模块，实算/天赋扫描不可用；抓取、市集、估价、poe.ninja、诊断、历史在 Linux/macOS 正常）。

## 推荐工作流

1. **参考系**：先确认参照 BD（同赛季 / 同升华 / 同主技能），没有就找一份并 pin 住。
2. **角色总览**：看四抗是否满、EHP/物承是否达标、精魂够不够。
3. **诊断缺口**：用 PoB 换装模拟和天赋扫描量化「差多少」。
4. **待办**：只做 Δ收益/成本比最高的几条，做完勾掉，下次快照自动复核。

## 装备升级量化评估（F-014）

单品孤立评估没有意义：升级只按「换到当前角色**整套 build** 上，PoB 前后实算」来算。

- **实算引擎（`pob-calc-mcp`）**：`pob_diff_bundles` 接收多个变体，每个变体可同时替换**一个或多个部位**（如武器+副手、双戒指）；对同一基线 build 做 whole-build before/after，返回 before/after/delta。`pob_diff_item` 是同引擎的单槽特例。
- **翻译（`poe-character-mcp`）**：`poe2_trade_item_pob_text` 把 CN 市集挂单（词缀/基底/防御属性/孔位/符文）转成英文 PoB2 物品文本；`poe-trade-mcp` 的挂单现在带 PoB 风格 `sockets` 与 `properties`。
- **编排与评分（`poe-copilot`）**：`evaluate_gear_candidates`（DSH 原生 `poe_evaluate_gear_candidates`）先按槽位扫描 CN 市集（或接收显式 `variants`，可多部位组合），逐个整套实算，然后：
  - 多维量化：DPS%、EHP%、物承%、生命/ES/护甲/闪避、四抗（含上限是否跌破）、力量/敏捷/智力需求、移速/格挡/压制；
  - 目标权重：按 `goal.strategy.survivalVsDps` 与基线缺口（缺抗/缺属性）自动加权，`focus` 可指定 `dps/tank/balanced/budget/resist/attribute`；
  - 真实成本：市集标价 → 实查汇率折算神圣石 → `综合分/D`；不编汇率，未折算币种如实标注；
  - 过滤：噪声阈值（默认综合 +2%）、跌破抗性上限/属性不满足硬惩罚并剔除、被压制、近似重复（保留更便宜/更优）、未翻译词缀不参与精确排名；
  - 排序推荐：默认最多 8 条（不是 3 条），并给「DPS 最高 / 最肉 / 补抗 / 性价比最高」与每个候选的推荐重点（DPS 向/肉度向/补抗向/均衡向）、权衡（涨跌）与未推荐原因。
- **标准流程/模板**：DSH 运行时技能 `poe-gear-eval`（自动出现在 skill 目录）；报告模板与反模式见该技能。
- **限制**：市集挂单→PoB 文本自动转换目前只覆盖 PoE2；PoE1 通过 `variants` 传英文 `itemText` 同样可整套/组合实算。价格为挂单价，不等于成交价。

## 配合 DSH Computer Use 操作市集 / 游戏

新版 DSH 给标准 Agent 内置了 `cua_run_code`（Computer Use：读窗口、截图、点击、输入）。插件不自己实现桌面控制，而是注册一个运行时技能 **`poe-desktop-operator`**，把 PoE 工具与 Computer Use 接起来：

- **先工具、后 UI**：查价/挂单/摊位/仓库坐标先用 `poe_search_trade`、`poe_my_market`、`poe_appraise_item`、`get_stash_layout` 等结构化工具；只有要「打开网页 / 点一下 / 游戏里看一下 / 发私聊」时才用 `cua_run_code`。
- **市集网页**：用工具生成交易页 URL → Computer Use 在**自己开的浏览器窗口**打开 → 读页面/截图核对 → 发 whisper 前**每次确认**（收件人 + 物品 + 原文）→ 支付/交易确认不代替用户。
- **游戏界面**：只读核对（角色面板、仓库页、市集摊位、tooltip）为主；移动/上架/改价/购买/交易等逐步确认；**禁止**自动化刷图/按键宏/自动交易等机器人行为（游戏规则 + 封号风险）。
- 依赖：DSH 版本带 Computer Use（标准预设自带 `cua_run_code`；内置 chat 预设没有）。没有 `cua_run_code` 的环境（独立网页 4719 / Antigravity）只给可点击链接与手动步骤，不会假装操作电脑。

## How it is wired

| Part | Where |
| --- | --- |
| Runtime (tool table, upstream MCP hub, stores) | `@poe-copilot/runtime`, bundled into `lib/host.js` |
| Panel UI | the shared single-file React build, served at `GET /poe/app` |
| Panel → runtime | `POST /poe/api/call` with `{ name, args }` |
| Sidebar tab | `client.js` registers tab kind `poe-copilot` on `sidebarRightTabs` |
| Agent side (DSH) | `poe_diagnose_build`, `poe_manage_todo`, `poe_pob_diff_item`, `poe_benchmark_*`, `poe_wealth`, … registered through `ctx.tools` |
| Agent side (Antigravity) | the MCP server (`packages/server`) uses the same runtime |

Because the tool table is shared, the panel, the DSH agent and the Antigravity agent never disagree about what a tool means — a fix in `defineCopilotTools` lands in all three.

## Native agent tools

Eleven tools are registered directly with the DSH tool registry (JSON Schema converted from the very same zod shapes the MCP transport uses), plus one `poe_copilot` meta-tool that runs any other table tool by name — so the long tail costs one schema instead of forty. `app_*` tools stay panel-internal.
