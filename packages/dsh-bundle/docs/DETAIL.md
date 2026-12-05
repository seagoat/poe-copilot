![PoE Copilot panel in the DSH right sidebar](preview.svg)

# PoE Build Copilot

The same build copilot that runs as an Antigravity side-pane MCP App, mounted as a
native **DSH right-sidebar tab**. One shared runtime, two harnesses.

## What the tab does

- **Diagnostics** — hard-rule gaps (resistances, survival, gem quality, gear slots) for
  the active PoE1 / PoE2 character against a `build-goal.yaml`.
- **TODOs** — snapshot-bound checklist; items linked to a gap auto-reverify after each
  fresh snapshot.
- **Layout** — 1:1 stash grid with real item sizes and in-game row/column labels.
- **Gear / appraisal** — rare-item valuation against the CN price database.
- **Trade** — rate-limited market search.
- **PoB workbench** — real `ΔDPS` / `ΔEHP` / `ΔMaxHit` through `pob-calc-mcp`, plus
  spectre / Animate Guardian supplement editing.

## How it is wired

| Part | Where |
| --- | --- |
| Runtime (tool table, upstream MCP hub, stores) | `@poe-copilot/runtime`, bundled into `lib/host.js` |
| Panel UI | the shared single-file React build, served at `GET /poe/app` |
| Panel → runtime | `POST /poe/api/call` with `{ name, args }` |
| Sidebar tab | `client.js` registers tab kind `poe-copilot` on `sidebarRightTabs` |
| Agent side | the Antigravity MCP server (`packages/server`) uses the same runtime |

Because the tool table is shared, the panel and the agent never disagree about what a
tool means — and a fix in `defineCopilotTools` lands in both harnesses at once.

## Shared state

`config.dataDir` points at the same directory the Antigravity plugin uses, so TODOs,
custom goals and item annotations are one journal across both harnesses: pin a
decision in one, pick it up in the other. Writes are atomic (`tmp` + rename); two
harnesses writing the same item within milliseconds resolve last-writer-wins.

## Upstream MCP children

The runtime lazily spawns `poe-character-mcp`, `poe-trade-mcp`, `poe-appraisal-mcp`,
`pob-calc-mcp` and `poe-ninja-mcp` on first use. Caches, snapshots and the
cross-process rate-limit ledger live in the upstream repositories, so a second
instance (this bundle and the DSH MCP mounts) shares one cache and one request
budget instead of duplicating them.
