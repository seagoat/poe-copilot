---
name: poe-copilot
description: Run the standardized PoE1 + PoE2 7-step build optimization loop using the poe-copilot MCP server and interactive Antigravity side-pane UI.
---

# PoE Build Copilot Workflow (PoE1 + PoE2)

Use this skill whenever the user wants to inspect, diagnose, price-check, appraise, or plan upgrades for a Path of Exile 1 (Tencent CN) or Path of Exile 2 (WeGame) character.

## Standard 7-Step Loop

1. **Open / Load Snapshot**: Call `open_copilot` (`game: "poe1"` or `"poe2"`, optional `goalId` / `snapshot`) to launch or update the Antigravity side-pane dashboard. To capture a fresh live snapshot after gear swaps or level-ups, call `refresh_snapshot` (`noStash: true` for fast PoE1 check; PoE2 WeGame takes ~2-4s).
2. **Calibrate `build-goal.yaml` (Human-in-the-Loop)**: Inspect current goals with `list_goals`. When starting a new league/character or changing budget/strategy, discuss budget tier, target content, and self-craft vs buy preference with the user, then persist via `save_goal`.
3. **Hard-Rule Gap Diagnostics**: Use `diagnose_build` (or `open_copilot`) to surface red/yellow/green gaps (resistances, gem quality/level, flask suffix overlaps, slot implicits/catalysts, PoE2 augment sockets & spirit).
4. **Quantitative PoB Diffs & Passive Tree Optimization**:
   - Never fabricate exact DPS/EHP/MaxHit deltas by mental math; use `sync_pob_calc`, `pob_diff_item`, `pob_simulate_mod`, and `pob_scan_tree` for exact local PoB calculations.
   - Whenever the character **levels up** or **changes passive tree nodes**, `open_copilot` / `diagnose_build` automatically triggers `pob_scan_tree` (or call `pob_scan_tree` explicitly) to compare nearby 1-4 pt Notables/Keystones/Masteries/Jewel Sockets and safe removable dead-end stubs.
   - **Official Simplified Chinese Naming**: Always cite the official Tencent CN passive node names (`nameCn` mapped from PoeCharm `zh-rCN/tree_dn.csv`) returned by `pob_scan_tree` (optionally with `nameEn` in parentheses) — never improvise ad-hoc Chinese translations of English passive names.
5. **Market Lookup, Per-Slot Affix Advisor & Auto-Scout (Shared Serial Lock)**:
   - Use `advise_slot_upgrades` for zero-network per-slot upgrade affix recommendations (priority `P0/P1/P2/keep`, recommended bases, must-have/bonus affixes, pitfalls, and budget-scaled trade queries) and `scout_slot_upgrade` to run one serial market search + local trap screening + cost-effective `#1 / #2 / #3` ranking with direct `poe.game.qq.com` URL (optionally persisting directly to `shopping-list.json`).
   - Use `search_trade` for active listings (defaults to `status: "securable"` on Tencent CN — never pass `online`, which silently returns 0; pure currency/lifeforce/fragments/boss keys/oils/catalysts are automatically routed to `poecurrency.top` with 0 rate-limit cost).
   - **Local Screening & Top-3 Ranking**: When advising a gear purchase, omit fixable/cheap filters (like blessable implicits or bench-craftable mods when an open affix works) so `search_trade` returns 8–12 concrete listings with `[基底]/[分裂]/[原生]/[工艺]` tags and open prefix/suffix counts. Screen and disqualify trap items locally (e.g. crafted attack speed blocking a Trigger suffix), optionally run `pob_diff_item` on the Top 2–3 finalists, and present a ranked `#1 / #2 / #3` shortlist with exact price, seller, key mods, eliminated traps, and trade URL.
   - Use `list_appraisable_items` and `appraise_item` (PoE1 only for now; PoE2 planned) to value the player's equipped or stash rare items and compute real swap net cost (`new item price - old item appraisal`), while respecting `reservedStash` guards.
   - All `search_trade` and `appraise_item` calls share a single-flight rate-limit queue (`3 req / 5s`); never fan out parallel trade calls.
6. **Proposal Gate (Benefit × Cost × Dedup) & Structured Decision Ledger**:
   - Before proposing any upgrade, craft, or respec, check the `dossier` (`⛔ 已否决 / 已搁置方案`) first so you never repeat previously rejected or already-evaluated proposals unless `revisitWhen` is triggered.
   - Evaluate every concrete proposal on BOTH **PoB benefit** (`pob_diff_item` / `pob_simulate_mod` / `pob_scan_tree`) and **Trade cost** (`shopping-list` cache or `search_trade` / `appraise_item`).
   - After reaching a conclusion on any proposal (`adopted` / `rejected` / `deferred` / `done`), call `manage_dossier` (`action: "add_decision"`) to persist `problem`, `proposal`, `benefit`, `cost`, `verdict`, `reason`, and `revisitWhen` (and `manage_shopping_list` for price quotes) before finishing the turn.
7. **Structured TODOs, Four-Store Sync & Milestone Cost Tracking**:
   - Track concrete fixes with `manage_todo` (`add` / `toggle` / `reverify`). After the player swaps gear, call `refresh_snapshot` to auto-verify resolved gaps and iterate to the next roadmap tier.
   - **Four-Store Sync Discipline**: Whenever the player transitions main skill, weapon archetype, ascendancy branch, or build stage (or when `BUILD_DRIFT` is flagged in diagnostics), ALWAYS synchronize ALL FOUR persisted stores before finishing the turn: (1) `save_goal` (update `title`, `mainSkill`, `archetype`, `resistTargets.baselineOffset`, `upgradeRoadmap`, and `milestones[]`); (2) `manage_todo` (close/clean superseded stage todos and add current-stage todos); (3) `manage_dossier` (`set_direction` / `add_decision`); (4) `manage_milestones` (`scan` upcoming transition baskets so HistoryView displays live Wealth vs. Milestone Cost curves and dip/bargain alerts).
