# 需求管理文档 (01-requirements.md) — PoE Build Copilot

> 依据架构蓝图 `ClaudeCode/poe/project/poe-copilot-architecture.md` 与 `ClaudeCode/poe/TODO.md` 维护。
> 宿主机：`Brian-thinkbook (192.168.12.103)` | 仓库：`E:\worksrc\poe-copilot`

## 当前阶段进度

- **Phase 1（骨架 + Antigravity 侧边栏闭环）**：✅ 已完成（2026-12-03；额外融合 `poe_appraisal` 共享串行限流接入）
- **Phase 2（独立仓 `pob-calc-mcp` LuaJIT 量化差分 + 接入 `poe-copilot`）**：✅ 已完成（2026-12-04；独立仓 `E:\worksrc\pob-calc-mcp` + 实时 PoB1/PoB2 实算面板与改词/换装模拟器 + 异步快照抓取 + 全量 env 透传修复 + Phase 2.5 天赋自动扫描 + 角色补充侧表结构化）
- **Phase 3（权威 BD 参考系 `poe-ninja-mcp` + PoE2 全闭环 & 多角色模板化）**：🚧 进行中（2026-12-05 已落地独立仓 `E:\worksrc\poe-ninja-mcp` + 第 5 路上游接入与侧边栏「参考系」Tab；剩余 PoE2 `pob_export`/市集估价待上游齐备）

---

## 功能点与验收清单

### F-001：游戏无关数据模型与双读上游适配器（`packages/core`）
- **US-001**：作为 PoE1 / PoE2 双修玩家，我希望顶层编排、缺口诊断与 UI 不绑定单一游戏或上游输出格式，能在 PoE1 国服与 PoE2（WeGame）之间无缝切换。
- **AC-001.1**：`CharacterSnapshot` 统一建模 PoE1（`equipment`/`gems`/`passives`）与 PoE2（`equipment`/`skills`/`jewels`/`talents`/`profile`），并清洗 PoE2 `[Tag|文本]` 标记。
- **AC-001.2**：`extractMcpPayload()` 遵循 ADR-04 双读兼容（优先 `structuredContent`，缺失回退 `JSON.parse(content[0].text)`），错误体映射为标准错误码（`AUTH_EXPIRED` / `RATE_LIMITED` / `UNSUPPORTED_BY_GAME`）。
- **AC-001.3**：单元测试覆盖 PoE1 与 PoE2 真实快照结构归一化。

### F-002：Build Goal Spec 与硬规则缺口诊断引擎（`packages/core`）
- **US-002**：作为正在调号的玩家，我希望用结构化 `build-goal.yaml` 表达目标与策略，并自动按红/黄/绿灯诊断抗性、宝石品质、药水词缀重叠、基底与大件路线。
- **AC-002.1**：提供 `zod` 校验的 `BuildGoalSpec` Schema，并内置 S31 `sigua`（`叁翼丝瓜`）与 PoE2 `黄瓜不` 样板 YAML。
- **AC-002.2**：硬规则引擎对 `sigua` 真实快照（`20261203-001919`）能准确检出冰/电/混沌抗缺口（基于快照与基线）、红蓝王基底/混沌抗洗练缺口、宝石品质补齐项、药水零重叠绿灯及仓库保留底子提示。
- **AC-002.3**：明确区分「快照直接观测」与「待 Phase 2 `pob-calc-mcp` 精确验证」指标，绝不拍脑袋造假 DPS。

### F-003：混合汇总型 MCP Server 与市集串行限流（`packages/server`）
- **US-003**：作为使用 Antigravity 的玩家，我希望侧边栏的刷新、勾选待办、查市集走确定性 0-token 后端调用，而复杂策略讨论交给对话 Agent。
- **AC-003.1**：内置 MCP Client 通过 stdio 懒连接 `poe-character-mcp` 与 `poe-trade-mcp`，暴露 `open_copilot`、`diagnose_build`、`refresh_snapshot`、`list_goals`、`save_goal`、`manage_todo`、`search_trade`、`upstream_status` 及 app-only 刷新/待办工具。
- **AC-003.2**：`poe-trade-mcp` 调用严格单飞串行排队并执行冷却间隔保护（遵守国服 `3 req/5s` 限流），国服默认 `status: "securable"` 而非失效的 `online`。
- **AC-003.3**：`open_copilot` 支持空参数 `{}` 启动，声明 `ui://poe-copilot/app.html`（MIME `text/html;profile=mcp-app`）与 `com.google.antigravity/ui` `aux_pane` + `global` 入口。

### F-004：Antigravity 侧边栏 MCP App SPA 与插件打包（`packages/ui` + `plugin/`）
- **US-004**：作为玩家，我希望一边在聊天框讨论调号方案，一边在右侧边栏实时查看缺口红绿灯、勾选待办、一键把缺口发回对话或挂入上下文，并可一键切到 PoE2。
- **AC-004.1**：前端使用 `@modelcontextprotocol/ext-apps` 打包为单文件 HTML（`vite-plugin-singlefile`），适配宿主明暗主题与 CSS 变量，无 `localStorage` 依赖。
- **AC-004.2**：根据 `app.getHostCapabilities()` 自动启停 `sendMessage` 与 `updateModelContext` 按钮（`global` 视图下优雅隐藏）。
- **AC-004.3**：生成 Antigravity 插件包（`plugin.json` / `mcp_config.json` / `assets/logo.svg` / `skills/` / `rules/`）并提供 Windows `.ps1` 与 Unix `.sh` 跨平台脚本，通过 PoE1 + PoE2 实机冒烟验证。
- **AC-004.4（增量扩展）**：集成 `poe-character-mcp` `stash_map` 1:1 真实格位（12×12 / 24×24 / 特殊仓 / 12×5 背包 / 1:1 人物纸娃娃），叠加防撞色四角符号（右上角 `$` 洋红高价 / `★` 翠绿有用 / `✕` 斜线暗化无效 / `?` 冰蓝未评估；底部通栏估价条；左上角备注标）、状态热力图与画笔快标；估价与快照抓取均改为后端异步任务 + 轮询，根治 40001 超时；修复 `StdioClientTransport` 透传完整 `process.env`。

### F-005：接入独立 `pob-calc-mcp` 真实计算引擎（Phase 2）
- **US-005**：作为正在调号的玩家，我希望诊断页直接展示本地 PoB 源码真实计算的抗性、DPS、EHP、MaxHit，并能在侧边栏里直接做毫秒级改词/换装模拟（`ΔDPS / ΔEHP / ΔMaxHit / Δ抗性`）。
- **AC-005.1**：`UpstreamMcpHub` 懒连接独立仓 `E:\worksrc\pob-calc-mcp`（第 4 路上游 MCP），Goal YAML 支持 `pobXmlPath` 自动载入实算指标。
- **AC-005.2**：`diagnoseBuild` 在 `pobCalc` 可用时以 `source: 'pob_calc'` 输出抗性与 PoB 指标卡片，暴露 `pob_diff_item` / `pob_simulate_mod` 及 0-token UI 模拟实验室。

### F-006：天赋优化自动扫描闭环与官方简中展示（Phase 2.5）
- **US-006**：作为每次升级或微调天赋的玩家，我希望系统自动检测角色等级或天赋树变更，调用 PoB 引擎扫描当前路线附近的高性价比天赋与已点低效末梢节点，并在对话与侧边栏中统一使用国服官方简体中文译名呈现收益对比。
- **AC-006.1**：`poe-copilot` 透传 `pob_scan_tree`（模型工具）与 `app_pob_scan_tree`（侧边栏 0-token 工具），支持按构筑偏好（`survival` / `dps` / `balanced`）与步数上限（默认 1~4 点）扫描。
- **AC-006.2**：维护本地角色天赋指纹缓存（`level` + `passivesHash` + `xmlPath`），当 `refresh_snapshot` / `sync_pob_calc` / `open_copilot` 检测到角色升级或天赋树变更时自动触发扫描并缓存，附带变更触发原因（`level_up` / `tree_changed` / `initial`）。
- **AC-006.3**：侧边栏 `PobWorkbench` 展示「天赋路线优化建议」面板（含官方简中译名、路径点数、单点与总计 `ΔDPS / ΔEHP / Δ物承伤 / Δ血量 / Δ抗性`、可退低效末梢点及一键发回对话按钮），并同步更新 `poe-copilot` 技能文档固化为标准流程。

### F-007：角色缺失实体结构化管理（灵体 / 幻化守卫 / S31 柳条人 4 槽位）✅ 已完成
- **US-007**：作为召唤/赛季机制玩家，我希望把云端 API 无法返回的灵体、幻化守卫装备与 S31 柳条人 4 部位脏器（含实际 Roll 值与原文）结构化持久存入 `poe-character-mcp` 侧表，并在侧边栏中统一用国服官方简体中文名称搜索、粘贴与保存。
- **AC-007.1**：`pob-catalog.ts` 对齐国服市集 `corpse`（38 组 114 个完美/普通/残次灵柩）+ `PoeCharm Monsters.csv`（共 290 个中文灵体含别称/光环关键词检索）、11 件幻化守卫国服官译预设（`幽魂之息 / 共鸣之面 / 恶风足迹 / 毁灭的逼近 / 坟场之链 / 变形者外衣 / 欺诈獠牙` 等）以及 164 种 S31 脏器（`viscera`）名称补全。
- **AC-007.2**：`PobWorkbench` 提供统一风格的 ① 灵体选择器、② 幻化守卫 6 槽位、③ 柳条人 4 部位槽位（`头部 / 躯干 / 上肢 / 下肢`，支持粘贴游戏 `Ctrl+C` 中文原文自动提取名称/物等/Roll 词缀并一键转入 PoB 英文词缀）、④ PoB 自定义战斗词缀，以及顶部常驻保存与未保存状态提示。

### F-008：权威 BD 参考系与四维结构化对比（独立仓 `poe-ninja-mcp` + `poe-copilot` 接入）✅ 核心已落地（2026-12-05）
- **US-008**：作为正在调号或评估流派天花板的玩家，我希望系统自动按当前角色「升华 + 主技能 + 近似阶段」从 `poe.ninja`（支持 PoE1 / PoE2）拉取权威 BD 群体共识与代表样本，对比装备、技能连法、天赋珠宝与同口径 PoB 攻防指标，自动输出可执行优化方向，而非只靠手写静态 Goal YAML。
- **AC-008.1（独立仓解耦）**：新建独立 MCP 仓 `E:\worksrc\poe-ninja-mcp`（第 5 路上游 MCP，供 `poe-copilot`、DSH 与其他客户端复用），内置磁盘 TTL 缓存（6–12h）与礼貌限流，绝不把 `poe.ninja` 外网解析逻辑塞进 `poe-copilot` 核心。
- **AC-008.2（三档分层对照组与反纸面造假）**：按当前角色指纹自动切出 ① **务实中配组**（同主技能 + 排除魔血/猎首 + 过滤高 EHP/HC/SSF，服务 10~30D 预算落地）、② **同技能顶配组**（终局毕业路线）、③ **同升华热门变种组**（横向优缺点评估）；严禁直接照搬 `poe.ninja` 纸面 DPS 榜一（尤其是召唤/毒伤失真场景）。
- **AC-008.3（四维结构化 Diff）**：输出 ① 装备共识 Diff（槽位 Top N 暗金/底材/词缀覆盖率）、② 技能 6L 与光环/诅咒组合 Diff、③ 天赋大点/专精/星团/珠宝覆盖率 Diff（联动 `pob_scan_tree` 官方简中名）、④ 代表样本 PoB 导入本地 `pob-calc-mcp` 同口径攻防对比。
- **AC-008.4（国服行情联动与中文化）**：所有英文物品/技能/天赋名经本地词典映射为国服官译，推荐的缺口件一键透传至 `poe-trade-mcp` 查国服真实价格（绝不把国际服通货价当国服价）。
- **AC-008.5（侧边栏交互）**：`poe-copilot` 新增「参考系对比」卡片/视图，展示三档对照摘要、高共识缺失项与代表样本 Diff，并支持一键生成 Goal 草案或加入待办。


### F-009：市集价格磁盘缓存、流动身家统计、个人市集摊位与主参考路线决策（C-12 / C-13 / C-14）
- **US-009**：作为玩家，我希望市集查价统一由 `poe-trade-mcp` 做可配置时效的磁盘缓存与新鲜度标注、自动统计仓库中可交易非绑定通货（排除账号绑定通货）、查看我的市集活跃摊位与快照后可能尚未取回的成交收益，并在参考系中横向对比多大佬方案后锁定一条主参考路线。
- **AC-009.1（C-12 价格缓存与新鲜度）**：`poe-trade-mcp` `search` 支持 `cacheMode`（`prefer_cache` / `live` / `cache_only`）与 `maxAgeSec`（默认 6h，可配置），落盘至 `cache/price-history/` 并保留 30 天滚动历史样本；返回体统一附带 `freshness` 元数据并在 Copilot UI 展示新鲜度徽章。
- **AC-009.2（C-13 流动身家）**：`poe-character-mcp` 新增 `wealth` 工具，零网络开销读取本地含仓快照（`-NoStash` 快照自动回溯最近含仓快照），严格按 `lockedToAccount` 拆分可交易非绑定通货与账号绑定通货；`poe-copilot` 顶部栏与诊断摘要实时展示。
- **AC-009.3（C-14 个人市集与成交追踪）**：`poe-trade-mcp` 新增 `my_market` 工具（聚合账号活跃摊位挂单与 `/api/trade/history/{league}` 官方成交记录，落盘缓存 15 分钟），标出滞销（≥48h）挂单与最新仓库快照之后新增成交（可能待取回收益），并支持一键发对话审计摊位定价。
- **AC-009.4（主参考路线锁定与多路线对比）**：`poe-copilot` 参考系 Tab 支持多大佬方案卡片横向对比、一键让 Copilot 结合短板与身家协助选路，并通过 `PinnedBenchmarkStore` 持久化锁定主参考路线并同步注入诊断上下文。

### F-010：PoB1 / PoB2 引擎全生命周期管理（安装 / 手动路径 / 检查更新 / 热重启 / UI 入口）✅ 已完成（2026-12-09）
- **US-010**：作为 Windows 双修玩家，我希望能在侧边栏 UI 与 CLI 脚本中直观查看 PoB1 / PoB2 引擎的当前状态与版本号，支持手动指定本地目录、一键检查 GitHub 最新版本并增量更新（含简中翻译表），更新或切换路径后自动热重启 `pob-calc-mcp` 立即生效，无需手动重启插件。
- **AC-010.1（版本追踪与更新检查）**：落盘记录 PoB1 / PoB2 安装版本（优先读取 `pob-state.json`，本地注册目录回退解析 `manifest.xml`），通过 GitHub `/releases/latest` 重定向零 API 配额检查最新 tag；`install-pob.mjs` 新增 `--check-update` 与 `--update`，并修复 `--force`/`--update` 跳过已有翻译 CSV 的缺陷。
- **AC-010.2（热重启与异步安装任务）**：`UpstreamMcpHub` 支持 `restartPobCalc()` 热重启；`packages/runtime` 暴露 `app_pob_env_status` / `app_pob_set_path` / `app_pob_start_install` / `app_pob_poll_install` / `app_pob_restart_worker`，支持长耗时下载实时进度轮询与配置变更后自动生效。
- **AC-010.3（侧边栏 UI 入口与表现）**：顶部栏提供带状态灯的 `PoB 引擎` 入口按钮，展开后展示 PoB1/PoB2 状态、版本对比、简中翻译表状态、手动路径输入框、一键检查更新/下载更新与重启引擎按钮。

### F-011：逐部位装备提升词缀指南与自动高性价比市集搜货（Slot Upgrade Advisor & Auto-Scout）✅ 已完成（2026-12-19）
- **US-011**：作为正在调号或卡关的玩家，我希望 Copilot 直接针对我当前已穿的每一个装备部位（武器、副手、头、胸、手、鞋、项链、双戒、腰带等），结合构筑类型、血抗/精魂/移速缺口与当前身家预算，给出「留/换」优先级、推荐基底与提升词缀方向，并支持一键打开预填好的国服市集链接手动挑货，或一键自动在市集检索并本地筛除坑货、按性价比排出 Top-3 实货榜单。
- **AC-011.1（逐部位词缀诊断引擎 · `packages/core`）**：新增游戏无关的 `buildSlotUpgradeAdvice()` 引擎，覆盖 PoE1 / PoE2 核心装备槽位，结合当前装备词缀、抗性缺口、角色等级/流派特征（陷阱/召唤/法术/攻击/精魂/移速/暴击等）与 Goal `slotChecks` / `upgradeRoadmap`，为每个部位输出：① 升级优先级（`P0 必换` / `P1 可升` / `P2 延后` / `keep 暂留`）；② 当前装备摘要与痛点诊断；③ 推荐基底、必选词缀（含目标数值区间）、加分词缀与避坑提示；④ 可直接执行的结构化 `TradeQueryHint`（含按当前流动身家估算的合理预算上限与 `ilvl` 约束，自动放宽可便宜修补的词缀）。
- **AC-011.2（自动高性价比搜货与本地排坑 · `packages/core` + `packages/runtime`）**：新增 `scoreAndRankTradeCandidates()` 本地评分器与 MCP/App 工具 `advise_slot_upgrades` / `scout_slot_upgrade`（及 0-token `app_scout_slot_upgrade`），严格复用 `poe-trade-mcp` 单飞串行队列与 6h 价格缓存，拉回候选挂单后本地自动扣分/剔除陷阱货（已腐化不可改、需求/词缀冲突、缺核心必选词缀等），按「词缀匹配度 × 性价比（价格适配预算）」输出 Top-3 实货榜单（标价、卖家、核心命中词缀、淘汰原因、直达市集链接），支持一键存入 `ShoppingListStore`。
- **AC-011.3（侧边栏 UI 交互 · `packages/ui`）**：在「装备与布局」与「市集速查」视图中提供「逐部位提升词缀指南」面板，逐槽位展示当前装 vs 推荐提升词缀标签（红/黄/绿状态）、推荐基底与预算；每个部位支持：①「一键打开市集手搜」（零延迟生成带预填过滤的 `poe.game.qq.com` 链接 / 填入市集速查表单）；②「自动扫性价比 Top-3」（0-token 实时/缓存搜货并内联展开 Top-3 实货卡片与淘汰摘要）；③「加入采购清单」与「发回对话深挖」。
- **AC-011.4（质量与打包验证）**：`packages/core` 补齐 PoE1 + PoE2 真实快照单元测试，`pnpm typecheck`、`pnpm test`、`pnpm build` 与 `--selftest` 全部通过，并同步更新 Antigravity 插件目录产物。

### F-012：流派漂移检测（四表同步闭环）+ 转型里程碑造价追踪与「身家 vs 成本」双曲线（Build Drift & Milestone Cost Tracker）✅ 已完成（2026-12-22）
- **US-012**：作为持续推进 BD 与规划后续转型的玩家，我希望：① 当角色已切换主技能/武器流派而 `build-goal.yaml` 与 `todos.json` 仍停留在旧方案时，系统能自动检测并告警，配合规则强制实现 Goal × Dossier × Todo × Milestone 四表同步；② 为后续每个大转型节点（Midgame / Endgame / 备选流派）配置硬门槛与核心装备/材料篮子，支持一键与定时串行采样国服实时造价、按真实 `poecurrency.top` 汇率折算为神圣石（D），并将「角色身家曲线」与「各转型节点剩余造价曲线」叠加展示在历史时间线图表中，同时对跌破预警线或低于 7 日均值 ≥15% 的单件触发低位捡漏提醒。
- **AC-012.1（流派漂移检测与待办修复 · `packages/core` + `packages/runtime`）**：
  - `diagnoseBuild()` 新增 `evaluateBuildDrift()`：比对快照实际主技能列表与 `goal.mainSkill`、主手武器大类与 `goal.archetype`，检出 `BUILD_DRIFT_MAIN_SKILL` / `BUILD_DRIFT_ARCHETYPE` 缺口并透传至 `contextWarnings`；
  - 修复 `manage_todo(add)` 在未传 `characterName` 时误绑定默认角色旧快照 ID 的缺陷；
  - `plugin/rules/AGENTS.md` 与 `plugin/skills/poe-copilot/SKILL.md` 固化「四表同步纪律」。
- **AC-012.2（转型里程碑 Schema 与持久化历史库 · `packages/core`）**：
  - `BuildGoalSpec` 与 `BuildGoalSpecSchema` 新增 `milestones?: BuildMilestoneSpec[]`（含 `minLevel`、`requirements[]` 与 `items[]` 篮子，每件支持 `quantity`、`owned`、`alertMaxDivine`、`fallbackPriceDivine` 与结构化 `query`）；
  - 新增 `MilestoneHistoryStore`（`milestone-history.json`，带文件锁与原子写入，保留最多 120 个历史采样点），提供 `normalizePriceToDivine()`（仅基于实查汇率折算，绝不编造汇率）与 `detectItemDip()`（跌破 `alertMaxDivine` 或低于 7 日均价 ≥15% 触发低位捡漏预警）。
- **AC-012.3（串行造价采样引擎与 MCP/App 工具 · `packages/runtime`）**：
  - `CopilotRuntime.scanMilestones()` 自动通过 `poecurrency.top`（0 限流）获取实时 `D:E` / `D:C` 汇率，再经单飞串行队列采样各里程碑未持有物品报价（优先采用中位价防假挂单干扰，保留分币种原文），结合实时角色身家落盘至 `milestone-history.json` 并注入 `CopilotDashboardState.milestoneTracking`；
  - 每次 `refresh_snapshot` / 侧边栏「抓新快照」完成角色数据刷新后，自动在后台非阻塞触发 `scheduleMilestoneSyncAfterRefresh()`（`prefer_cache` 6h 缓存、单飞去重），把新快照身家与转型造价同步落盘到历史曲线，无需另建定时任务；
  - 暴露模型工具 `manage_milestones`（`get` / `scan` / `toggle_owned` / `upsert_milestone` / `remove_milestone`）及 0-token UI 工具 `app_milestone_history` / `app_milestone_scan` / `app_milestone_toggle_owned`。
- **AC-012.4（历史时间线双曲线与捡漏雷达 UI · `packages/ui`）**：
  - `HistoryView.tsx` 升级 `MultiLineChart` 支持实线/虚线混排与单点水平参考线，新增「身家 vs 转型节点造价（神圣石 D）」视图；
  - 内置「转型节点造价 & 捡漏雷达」卡片：展示各节点前置门槛、剩余造价 vs 身家进度条、单件明细（支持一键勾选已持有与直达市集）、低位捡漏绿色徽章及 0-token「采样节点造价」按钮；
  - 为 `丝翼零瓜` 配置真实 Midgame / Endgame / 匕首玩具三套里程碑篮子并完成全量测试、构建、插件同步与冒烟验证。

### F-013：参考系页面信息架构重构（紧凑方案账本 + 四源并列探索 + 先评估后入库）✅ 已完成（2026-12-22）
- **US-013**：作为正在推进当前 BD 并观望潜在转型路线的玩家，我希望参考系页面不再被冗长的历史评估账本和无关职业/模式的大盘刷屏，而是：① 顶部折叠展示角色方向与阶段重点，按需展开评估账本明细；② 下方把「同升华（默认） / 同职业（免重练） / 本赛季热门 / 手动与自定义来源」作为四个并列来源 Tab；③ 每个候选 BD 默认主动作是「评估换线性价比」（优势、硬伤、国服真实造价对比当前身家），仅在确定切换参考系后才弱化触发「入库」做四维对标。
- **AC-013.1（紧凑可折叠评估账本 · `App.tsx`）**：角色方向卡片默认收起决策明细，仅保留当前主线、当前阶段、主路线徽章与 `✅ 已采纳/完成` / `⛔ 已否决/搁置` 计数；点击展开后支持按全部 / 已否决搁置 / 已采纳筛选明细。
- **AC-013.2（四源并列探索与相关性分层 · `BenchmarkView.tsx`）**：内置 PoE1 / PoE2 职业-升华-官译映射表，默认选中「同升华」并仅展示主 SC 大盘（可选勾选含 HC/SSF）；「同职业」支持一键切换同底子职业下的其他升华（免重练）；「本赛季热门」展示全职业大盘；「手动 / 自定义来源」与前三项并列作为一级评估入口。
- **AC-013.3（先评估后入库交互闭环 · `BenchmarkView.tsx`）**：所有天梯徽章、在线攻略条目与手动输入来源均以「评估换线性价比」作为主按钮（自动注入当前主技能与 PoE1/PoE2 真实身家）；移除侵略性的「一键拉取前 3 入库」，将「入库」降级为确认切线后的次级操作。

### F-014：升级性价比与「买 vs 做 EV」量化引擎（`packages/core` + `packages/runtime` + `packages/ui`）✅ 已完成（2026-12-30）
- **US-014**：作为正在对比多个换装/自制方案的玩家，我希望系统结合 PoB 实算的 `ΔDPS / ΔEHP / ΔMaxHit`、实时汇率折算后的神圣石成本、以及做装概率（含坏底风险），自动给出 **每 D 收益（DPS/D、EHP/D）** 排序和 **买现成 vs 自制（期望 / P50 / P63 / P80 / P90 防上头预算）** 量化结论。
- **AC-014.1（纯确定性核心算法 · `packages/core/src/upgrade-ev.ts`）**：支持几何分布多步工艺期望/分位（`mean` / `p50` / `p63` / `p80` / `p90`）、坏底重来成本折算、按 `survival-first / balanced / dps-first` 加权的综合性价比评分、`hoursToFund` 刷图回本时间计算，以及 100% 单元测试覆盖。
- **AC-014.2（MCP 与 0-token App 工具 · `packages/runtime`）**：暴露 `evaluate_upgrade_ev` 与 `app_evaluate_upgrade_ev`，自动复用 `poecurrency.top` 实时汇率、当前流动身家与 Goal 策略，并支持传入 `pobItemText` 自动调用 `pob_diff_item` 补全 `ΔDPS / ΔEHP`。

### F-015：里程碑专属掉落过滤器生成器与 1/2 代语法校验器（`packages/core` + `packages/runtime` + `packages/ui`）✅ 已完成（2026-12-30）
- **US-015**：作为推进 BD 里程碑的玩家，我希望系统基于当前快照与下一阶段 `upgradeRoadmap` / `milestones` / `shoppingList` / 诊断缺口，自动生成一段只高亮我下一步急需底材、暗金、珠宝与做装材料的 `.filter` 补丁，并在输出前完成 PoE1 / PoE2 1.0 语法与防串台校验。
- **AC-015.1（生成与校验引擎 · `packages/core/src/loot-filter.ts`）**：提供 `generateMilestoneFilterPatch()` 与 `validateLootFilter()`，支持 PoE1 / PoE2 差异化规则（检出 PoE2 禁用关键字如 `LinkedSockets` / `SocketGroup` / `ElderItem`、RGB 越界、FontSize 越界、未闭合引号及可选 BaseType 校验）。
- **AC-015.2（工具与侧边栏入口）**：暴露 `generate_loot_filter`、`validate_loot_filter` 与 `app_generate_loot_filter`，支持一键复制或安全写入游戏过滤器目录（不覆盖非 Copilot 过滤器）。

### F-016：本地离线 PoE1/PoE2 游戏知识库（SQLite FTS5，防 1/2 代机制串台）✅ 已完成（2026-12-30）
- **US-016**：作为双修 PoE1 与 PoE2 1.0 的玩家，我希望 Agent 在讨论宝石、底材、暗金、基石和 1/2 代机制差异时，直接检索从本机 PoB1 / PoB2 `src/Data` 自动构建的离线索引，而不是靠大模型记忆把 PoE1 机制错套到 PoE2 1.0。
- **AC-016.1（自动索引与 FTS5 检索 · `packages/runtime/src/gamedata-index.ts`）**：从本机 PoB1/PoB2 `src/Data`（`Gems.lua`、`Bases/*.lua`、`Uniques/*.lua`）与内置 PoE1/PoE2 1.0 机制防踩坑条目构建版本化 SQLite FTS5 缓存（支持无 `node:sqlite` 环境自动回退内存词法索引），支持按 `game` / `kind` / 中英文关键词检索。
- **AC-016.2（工具注册与过滤器联动）**：暴露 `search_gamedata` 工具，并将本地底材表透传给 `validate_loot_filter` 做真实 BaseType 校验。

### F-017：`poe-ninja-mcp` 反选排除语法（`!`）与场景预设过滤（`sleeper` / `league_start` / `boss_killer` / `hc_tank`）✅ 已完成（2026-12-30）
- **US-017**：作为在参考系页找抄作业目标的玩家，我希望支持 `!Mageblood !Headhunter` 排除语法以及「开荒向 / 冷门黑马 / 攻坚 / 硬核肉盾」场景预设一键筛选在线 BD 攻略。
- **AC-017.1（`poe-ninja-mcp` 过滤引擎）**：`benchmark_discover` 支持 `exclude: string[]`、`skillQuery` 内联 `!关键词` 语法及 `preset`（`sleeper` / `league_start` / `boss_killer` / `hc_tank`），同步透传至 `poe-copilot` `upstream.ts` / `tools.ts` 与 `BenchmarkView.tsx` 快捷筛选胶囊。

### F-018：PoB 试改沙盒升级 + 顶栏「🧰 工具箱」独立工作区 + 三宿主（Antigravity / DSH / Standalone Web）全量同步 ✅ 已完成（2026-12-30）
- **US-018**：作为同时使用 Antigravity 侧栏、DSH 插件和独立 Web 的玩家，我希望所有新增的核心能力（多件换装联调、主技能宝石调级/换辅石、买 vs 做 EV 多方案对比、里程碑过滤器生成/校验、离线 FTS5 游戏知识库）都有醒目的入口、清晰的流程和一致的 4 列属性前后对比表，并且三大宿主同步更新。
- **AC-018.1（`pob-calc-mcp` 宝石试算）**：新增 `simulate_gem` LuaJIT worker RPC 与 `pob_simulate_gem` 工具，并在 `buildSummary` 输出 `mainSkillGems`，实现零污染模拟主技能组宝石等级、品质、开关及替换辅助宝石。
- **AC-018.2（`PobWorkbench` 三模式试改沙盒）**：升级「🧪 PoB 试改沙盒」支持「① 加词缀 / ② 多件换装联调（含预计总价 D 与 ΔDPS%/D、ΔEHP%/D）/ ③ 宝石调级与换辅石」，统一用 4 列 `属性 | 修改前 | 试改后 | 变化` 表展示，未算项以 `—` 区分真实 `0`。
- **AC-018.3（顶栏「🧰 工具箱」与三宿主同步）**：顶栏新增独立 `🧰 工具箱` Tab（`ToolkitView.tsx`）承接多方案 EV 排雷、里程碑过滤器生成+1/2代校验、离线 SQLite FTS5 知识库检索；同步注册 `app_pob_simulate_gem` / `app_pob_diff_bundle` / `app_search_gamedata` / `app_validate_loot_filter`（总计 96 工具）与 DSH `NATIVE_TOOLS`，并全量重建 Antigravity `plugin/`、DSH `release/dsh-bundle/` 与 Standalone Web。

### F-019：PoE2 实时仓库读取器多页缓存、子页支持、OCR 噪声过滤与三宿主联动 ✅ 已完成（2026-12-31）
- **US-019**：作为 PoE2 玩家，我希望「装备与布局」能直接秒开展示多页实时扫描缓存（键鼠/手柄双模式自动适配），切换页签不抢鼠标，并提供醒目的「读当前页 / 全量扫多页」按钮与文件夹子页工具透传。
- **AC-019.1（`PoE2ItemReader.ps1` 键鼠列表噪声过滤）**：`Get-KbmTabList` 增加悬浮提示/堆叠数字正则过滤及 `35px` 行距等距链筛选，剔除聊天与悬浮提示叠字噪声。
- **AC-019.2（本地多页缓存与自动导入 · `packages/runtime/src/poe2-reader.ts`）**：新增 `poe2-stash-cache.json` 持久化合并器（多页合并、保留背包、自动导入更新的 `reader_result.json`、自然页号排序），并补齐 `profile / pages / subpages / listSubpages / clickSubpage` 完整透传与单测。
- **AC-019.3（1:1 布局多页切换与显式扫描控制 · `upstream.ts` / `tools.ts` / `LayoutView.tsx` / `App.tsx`）**：`get_stash_layout` / `app_load_stash_layout` 支持 `scanMode: 'cached' | 'current' | 'all_pages'`（PoE2 默认 `'cached'` 0ms 秒开展示全量 `tabsMeta` + `allTabs`），UI 顶部提供「📷 读当前页」与「📚 全量扫多页」显式触发按钮与进度提示，并同步重建 Antigravity、DSH、Standalone Web 三宿主产物与市场索引。
