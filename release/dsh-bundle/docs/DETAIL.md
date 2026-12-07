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
| Agent side (DSH) | `poe_diagnose_build`, `poe_manage_todo`, `poe_pob_diff_item`, `poe_benchmark_*`, `poe_wealth`, … registered through `ctx.tools` |
| Agent side (Antigravity) | the MCP server (`packages/server`) uses the same runtime |

Because the tool table is shared, the panel, the DSH agent and the Antigravity agent never
disagree about what a tool means — a fix in `defineCopilotTools` lands in all three.

## Native agent tools

Eleven tools are registered directly with the DSH tool registry (JSON Schema converted from
the very same zod shapes the MCP transport uses), plus one `poe_copilot` meta-tool that runs
any other table tool by name — so the long tail costs one schema instead of forty.
`app_*` tools stay panel-internal.

Tools that need a long-running upstream call (`refresh_snapshot`, `pob_*`) still work through
the meta-tool; nothing blocks the agent's turn on a socket.

## Cross-harness handoff

`config.dataDir` points at **the directory the running Antigravity plugin uses**
(`~/.gemini/antigravity/plugin_data/poe-copilot`), so TODOs, item annotations, PoB
supplements, tree scans, custom goals and pinned benchmarks are one journal across both
harnesses: pin a decision in one, pick it up in the other. The repository's `.data`
directory only ever holds selftest/smoke leftovers.

Writes are atomic (`tmp` + rename) behind a `.lock` file, so two harnesses writing at
the same moment no longer lose an update.

The panel polls `GET /poe/api/stamp` (15 s) and reloads the dashboard whenever another
harness touched the shared files — the agent's own `poe_manage_todo` writes show up
without a manual refresh.

The active panel is shared too (`ui-state.json`): switch to 交易 in Antigravity, open the
DSH tab, and it resumes there. Merge-on-write, read-on-mount, debounced — never a live
mirror, so the two harnesses cannot fight over focus.

## Panel → conversation

Two directions, both host-side:

| Panel action | Route | Host call |
| --- | --- | --- |
| 挂入上下文 (context only, does not wake the agent) | `POST /poe/api/inject` `{mode:'context'}` | `agent.inject(message)` |
| 发到对话 (queues an ordinary follow-up turn) | `POST /poe/api/inject` `{mode:'prompt'}` | `agent.followup(message)` |

The panel lives in an iframe and cannot see its Session, so the tab's client half
reads `data-sidebar-right-session` from its sidebar ancestors and passes that id
along; the Host resolves the agent through `ctx.get('agents').get(id)`, trying both
`<uuid>` and `session-<uuid>` spellings.

## Upstream MCP children

The runtime lazily spawns `poe-character-mcp`, `poe-trade-mcp`, `poe-appraisal-mcp`,
`pob-calc-mcp` and `poe-ninja-mcp` on first use. Caches, snapshots and the
cross-process rate-limit ledger live in the upstream repositories, so a second
instance (this bundle and the DSH MCP mounts) shares one cache and one request
budget instead of duplicating them.
