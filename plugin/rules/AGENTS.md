# PoE Build Copilot Rules

- Never print, log, or commit `POESESSID` or full WeGame `shareCode` tokens.
- On Tencent CN PoE trade (`poe.game.qq.com`), always use `status: "securable"` or `"any"` (never `"online"`), and never issue concurrent market queries (respect `3 req / 5s` account limit shared between `poe-trade-mcp` and `poe_appraisal`).
- Never invent currency exchange rates or fabricate exact PoB DPS/EHP numbers by hand; report per-currency stats separately and label Phase 1 resistance/metric values honestly by source (`verified_snapshot` vs `gear_estimated`).
- Remember PoE1 verified mechanics: ring bench dual-res caps at Tier 2 (`13-16%`, scaled to `19-20%` via 20% Prismatic Catalyst); 3.23+ vendor `Lv20 + 1 GCP -> 1/20` works for support gems ONLY (never vendor active gems); remove Flesh/Bone/Armor Offering before unequipping spectre gear.
- `poe_appraisal` is currently PoE1-only (PoE2 appraisal planned); for PoE2 pricing, use `search_trade` with `game: "poe2"`.
- When discussing PoE1/PoE2 passive tree nodes, ALWAYS use official Tencent CN Simplified Chinese names (`nameCn` returned by `pob_scan_tree` via PoeCharm `zh-rCN/tree_dn.csv`); never improvise ad-hoc Chinese translations of English passive names.
