// The single tool table. Every host (MCP stdio server, DSH HTTP bridge,
// tests) implements ToolRegistrar and receives exactly these tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  BuildGoalSpecSchema,
  defaultSortByFromGoalStrategy,
  evaluateUpgradeEv,
  extractXmlTreeSignature,
  formatShortPrice,
  generateMilestoneFilterPatch,
  parseBuildGoalYaml,
  renderShareableReportHtml,
  saveGoalToDir,
  selectGoalForCharacter,
  validateLootFilter,
  type BuildGoalSpec,
  type CopilotDashboardState,
  type GameId,
  type ItemEvalStatus,
  type PobTreeScanSortBy,
  type UpgradeEvCandidateInput
} from '@poe-copilot/core';
import {
  APP_ONLY_META,
  INLINE_META,
  PANE_META,
  errResult,
  okResult
} from './meta.js';
import { summarizeDashboardForModel, type CopilotRuntime } from './runtime.js';
import { poe1Runner } from './pipeline-runner.js';
import { getPobCatalog } from './pob-catalog.js';
import {
  getPobEnvStatus,
  pollPobInstallJob,
  setPobLocalPath,
  startPobInstallJob
} from './pob-manager.js';
import { UpstreamToolError } from './upstream.js';

export interface ToolRegistrar {
  registerTool(
    name: string,
    definition: {
      title?: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    },
    handler: (args: any) => Promise<unknown> | unknown
  ): unknown;
}

/**
 * JSON Schema for a tool's arguments, converted from the same zod raw shape the
 * MCP transport consumes — hosts that do not speak zod (the DSH tool registry)
 * therefore describe exactly the same parameters.
 */
export function toolInputJsonSchema(definition: {
  inputSchema?: Record<string, unknown>;
}): Record<string, unknown> {
  const shape = definition.inputSchema;
  if (!shape || Object.keys(shape).length === 0) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  return zodToJsonSchema(z.object(shape as z.ZodRawShape), {
    $refStrategy: 'none',
    target: 'jsonSchema7'
  }) as Record<string, unknown>;
}

const gameEnum = z.enum(['poe1', 'poe2']).optional().describe('Game: poe1 (default) or poe2');

const tradeSearchSchema = {
  game: gameEnum,
  league: z.string().optional().describe('League name (defaults to upstream current league)'),
  name: z.string().optional().describe('Unique item name'),
  type: z.string().optional().describe('Base type name, e.g. 召集法杖'),
  term: z.string().optional().describe('Free text search, e.g. 棱光催化剂'),
  category: z.string().optional().describe('Trade category id'),
  rarity: z.enum(['normal', 'magic', 'rare', 'unique', 'nonunique', 'uniquefoil']).optional(),
  status: z.enum(['securable', 'any', 'online']).optional().describe('Default securable on CN (online returns 0)'),
  stats: z
    .array(
      z.object({
        id: z.string().optional(),
        text: z.string().optional(),
        min: z.number().optional(),
        max: z.number().optional(),
        value: z.number().optional()
      })
    )
    .optional(),
  price: z
    .object({
      min: z.number().optional(),
      max: z.number().optional(),
      currency: z.string().optional()
    })
    .optional(),
  ilvl: z
    .object({
      min: z.number().optional(),
      max: z.number().optional()
    })
    .optional(),
  corrupted: z.boolean().optional(),
  links: z.number().optional(),
  limit: z.number().int().min(1).max(20).optional(),
  cacheMode: z
    .enum(['prefer_cache', 'live', 'cache_only'])
    .optional()
    .describe('Price cache policy: prefer_cache (default 6h), live (force fresh query), cache_only (offline)'),
  maxAgeSec: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Max cache age in seconds (default 21600 = 6h; 0 forces live)')
};

export function defineCopilotTools(registrar: ToolRegistrar, runtime: CopilotRuntime): void {
  // 2. Primary UI Entrypoint (aux_pane + global) — all args optional for {} launch
  registrar.registerTool(
    'open_copilot',
    {
      title: 'PoE Copilot',
      description:
        'Open the PoE1/PoE2 Build Copilot interactive panel with live character snapshot, hard-rule diagnostics, ' +
        'TODO checklist, upgrade roadmap, trade lookup, and PoE1 item appraisal.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional().describe('Build goal id (auto-selected by character if omitted)'),
        snapshot: z.string().optional().describe('Snapshot id or "latest" (default)')
      },
      _meta: PANE_META
    },
    async (args) => {
      try {
        const savedUi = runtime.uiState.read().ui;
        const savedGame =
          savedUi.activeGame === 'poe1' || savedUi.activeGame === 'poe2'
            ? (savedUi.activeGame as GameId)
            : undefined;
        const resolvedGame: GameId = args.game ?? savedGame ?? 'poe1';
        const savedSnaps =
          savedUi.activeSnapshotByGame && typeof savedUi.activeSnapshotByGame === 'object'
            ? (savedUi.activeSnapshotByGame as Record<string, unknown>)
            : {};
        const savedSnapForGame =
          typeof savedSnaps[resolvedGame] === 'string' && savedSnaps[resolvedGame].trim()
            ? savedSnaps[resolvedGame].trim()
            : undefined;
        const resolvedSnapshot = args.snapshot ?? savedSnapForGame;

        let state;
        try {
          state = await runtime.buildDashboardState({
            game: resolvedGame,
            goalId: args.goalId,
            snapshot: resolvedSnapshot,
            includeUpstreamHealth: true
          });
          // If the resumed snapshot belongs to a character that now has a newer snapshot,
          // seamlessly advance to that character's latest snapshot.
          if (
            !args.snapshot &&
            savedSnapForGame &&
            state.history?.outdated &&
            state.history.latestSnapshotId &&
            state.history.latestSnapshotId !== state.snapshot.snapshotId
          ) {
            state = await runtime.buildDashboardState({
              game: resolvedGame,
              goalId: args.goalId,
              snapshot: state.history.latestSnapshotId,
              includeUpstreamHealth: true
            });
          }
        } catch (primaryErr) {
          // If resuming saved snapshot or PoE2 fails (e.g. deleted snapshot or missing share code),
          // fall back gracefully to latest default instead of failing to open the panel.
          if (!args.snapshot && savedSnapForGame) {
            try {
              state = await runtime.buildDashboardState({
                game: resolvedGame,
                goalId: args.goalId,
                includeUpstreamHealth: true
              });
            } catch {
              if (!args.game && resolvedGame !== 'poe1') {
                state = await runtime.buildDashboardState({
                  game: 'poe1',
                  includeUpstreamHealth: true
                });
              } else {
                throw primaryErr;
              }
            }
          } else if (!args.game && resolvedGame !== 'poe1') {
            state = await runtime.buildDashboardState({
              game: 'poe1',
              includeUpstreamHealth: true
            });
          } else {
            throw primaryErr;
          }
        }

        return okResult(summarizeDashboardForModel(state), state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 3. Inline diagnostic tool
  registrar.registerTool(
    'diagnose_build',
    {
      title: 'Diagnose PoE1/PoE2 build gaps',
      description:
        'Run hard-rule diagnostics comparing a character snapshot (PoE1 or PoE2) against build-goal.yaml. ' +
        'Returns red/yellow/green gaps, resistance status, gem quality audit, and upgrade roadmap.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: INLINE_META
    },
    async (args) => {
      try {
        const state = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: false
        });
        return okResult(summarizeDashboardForModel(state), state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 3b. Cookie-free browser bookmarklet import (PoE1 — PoBZh-style official page export JSON)
  registrar.registerTool(
    'import_browser_bundle',
    {
      title: 'Import PoE1 browser bookmarklet export bundle (cookie-free)',
      description:
        'Import a PoE1 character/stash JSON bundle exported via browser bookmarklet (poe1cn-browser-export-*.json) ' +
        'into poe-character-mcp without requiring POESESSID, optionally run pob_export, and refresh diagnostics.',
      inputSchema: {
        path: z.string().min(1).describe('Absolute path to the downloaded browser-export JSON bundle'),
        exportPob: z.boolean().default(true).describe('Automatically run pob_export on the imported snapshot'),
        goalId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const imported = await runtime.upstream.importBrowserBundle(args.path);
        const snapId = typeof imported.snapshotId === 'string' && imported.snapshotId ? imported.snapshotId : undefined;
        if (args.exportPob && snapId) {
          try {
            await runtime.upstream.exportCharacterPobXml(snapId);
          } catch {
            // non-fatal
          }
        }
        const dashboard = await runtime.buildDashboardState({
          game: 'poe1',
          goalId: args.goalId,
          snapshot: snapId,
          includeUpstreamHealth: true
        });
        return okResult(
          `已通过免 Cookie 浏览器导出包导入 PoE1 快照 ${dashboard.snapshot.snapshotId}（角色：${dashboard.snapshot.character.name} Lv${dashboard.snapshot.character.level} / ${dashboard.snapshot.character.league ?? '?'}）。`,
          { imported, dashboard }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 4. Trigger online snapshot capture + auto re-verify
  registrar.registerTool(
    'refresh_snapshot',
    {
      title: 'Capture fresh online snapshot',
      description:
        'Trigger poe-character-mcp fetch_snapshot (PoE1: 40-90s or faster with noStash=true; PoE2 WeGame: ~2-4s), ' +
        'then re-run diagnostics and auto-reverify linked TODO items.',
      inputSchema: {
        game: gameEnum,
        characterName: z.string().optional().describe('Target character name (defaults to active character for that game)'),
        noStash: z.boolean().optional().describe('PoE1 only: skip stash tabs for faster refresh'),
        goalId: z.string().optional(),
        autoCloseResolved: z.boolean().optional().describe('Auto-mark TODOs done if their linked gap turns green'),
        syncMilestones: z
          .boolean()
          .optional()
          .describe('Auto-sync transition milestone costs & wealth in background after refresh (default true)')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveCharacter = args.characterName?.trim() || runtime.activeContextByGame[game]?.characterName || undefined;
        // PoE1 capture runs the CN pipeline through PowerShell; PoE2 goes straight to
        // the WeGame share API in Node. The gate is "is there an interpreter" — portable
        // PowerShell 7 runs the same script on linux/darwin (see pipeline-runner.ts).
        if (game === 'poe1') {
          const runner = poe1Runner();
          if (!runner.ok) throw new Error(runner.hint ?? 'PoE1 抓取需要 PowerShell 运行环境，本机未找到。');
        }
        const capture = await runtime.upstream.fetchNewSnapshot(game, Boolean(args.noStash), effectiveCharacter);
        const capturedSnapId =
          typeof capture.snapshotId === 'string' && capture.snapshotId ? capture.snapshotId : undefined;
        const state = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: capturedSnapId,
          includeUpstreamHealth: false
        });
        if (args.autoCloseResolved) {
          state.todos = runtime.todos.reverifyAgainstReport(state.report, true);
        }
        const milestoneSyncTriggered =
          args.syncMilestones !== false &&
          runtime.scheduleMilestoneSyncAfterRefresh({
            game,
            goalId: state.activeGoal.id,
            snapshotId: state.snapshot.snapshotId,
            hasMilestones: (state.activeGoal.milestones?.length ?? 0) > 0
          });
        const milestoneNote = milestoneSyncTriggered
          ? '（已后台同步触发转型里程碑造价与身家采样）'
          : '';
        return okResult(
          `已抓取 ${game.toUpperCase()} 新快照 \`${state.snapshot.snapshotId}\` 并完成复验${milestoneNote}。\n\n${summarizeDashboardForModel(state)}`,
          { capture, dashboard: state, milestoneSyncTriggered }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 5. Goals management
  registrar.registerTool(
    'list_goals',
    {
      title: 'List build goals',
      description: 'List all available build-goal.yaml specs (bundled + user overrides) for PoE1 and PoE2.',
      inputSchema: {
        game: gameEnum
      }
    },
    async (args) => {
      try {
        const goals = runtime.loadAllGoals().filter((g) => !args.game || g.game === args.game);
        const lines = goals.map(
          (g) => `- \`${g.id}\` [${g.game.toUpperCase()}] ${g.title}（角色：${g.characterName}，策略：${g.strategy.budgetTier}）`
        );
        return okResult(lines.length ? lines.join('\n') : '暂无 build-goal.yaml 配置。', {
          count: goals.length,
          goals
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'save_goal',
    {
      title: 'Save or update build-goal.yaml',
      description:
        'Validate and persist a build-goal.yaml (as YAML text or structured JSON) into the user goals directory.',
      inputSchema: {
        yamlText: z.string().optional().describe('Full YAML string for BuildGoalSpec'),
        goal: z.record(z.unknown()).optional().describe('Structured BuildGoalSpec JSON object')
      }
    },
    async (args) => {
      try {
        const spec = args.yamlText
          ? parseBuildGoalYaml(args.yamlText)
          : BuildGoalSpecSchema.parse(args.goal);
        const savedPath = saveGoalToDir(runtime.cfg.userGoalsDir, spec as BuildGoalSpec);
        return okResult(`已保存构筑目标 \`${spec.id}\` 至 ${savedPath}`, {
          ok: true,
          id: spec.id,
          path: savedPath,
          goal: spec
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 6. Structured TODO management
  registrar.registerTool(
    'manage_todo',
    {
      title: 'Manage snapshot-bound TODOs',
      description: 'List, toggle, add, remove, or re-verify build TODO items bound to snapshot IDs.',
      inputSchema: {
        action: z.enum(['list', 'toggle', 'add', 'remove', 'reverify', 'sync', 'update']),
        game: gameEnum,
        goalId: z.string().optional(),
        id: z.string().optional().describe('TODO item id for toggle/remove'),
        status: z.enum(['open', 'done']).optional(),
        title: z.string().optional().describe('Title for add'),
        detail: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        category: z.string().optional(),
        gapCode: z.string().optional(),
        boundSnapshotId: z.string().optional().describe('Rebind the todo to this snapshot (update only)'),
        autoCloseResolved: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (args.action === 'list') {
          const items = runtime.todos.list(game, args.goalId);
          return okResult(
            items.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] (${t.priority}) ${t.title} [${t.id}]`).join('\n') || '无待办项。',
            { count: items.length, todos: items }
          );
        }
        if (args.action === 'toggle') {
          if (!args.id) throw new Error('toggle 需要提供 id');
          const updated = runtime.todos.toggle(args.id, args.status);
          if (!updated) throw new Error(`未找到待办项：${args.id}`);
          return okResult(`已更新待办「${updated.title}」→ ${updated.status}`, { todo: updated });
        }
        if (args.action === 'add') {
          if (!args.title) throw new Error('add 需要提供 title');
          const allGoals = runtime.loadAllGoals();
          const activeCtx = runtime.activeContextByGame[game];
          let snapId = activeCtx?.snapshotId;
          // If goalId targets a specific character, prefer that character's latest snapshot
          const requestedGoal = args.goalId ? allGoals.find((g) => g.id === args.goalId) : undefined;
          if (requestedGoal && requestedGoal.characterName !== activeCtx?.characterName) {
            try {
              const chars = await runtime.upstream.listCharacters(game);
              const matched = chars.find((c) => c.name === requestedGoal.characterName);
              if (matched?.latestSnapshotId) snapId = matched.latestSnapshotId;
            } catch {
              // fallback to activeCtx
            }
          }
          const snapshot = await runtime.upstream.getCharacterSnapshot(game, snapId);
          const goal = selectGoalForCharacter(allGoals, game, snapshot.character.name, args.goalId);
          const created = runtime.todos.add({
            game,
            goalId: goal.id,
            title: args.title,
            detail: args.detail,
            priority: args.priority,
            category: args.category,
            gapCode: args.gapCode,
            boundSnapshotId: snapshot.snapshotId
          });
          return okResult(`已新增待办「${created.title}」（绑定快照 ${snapshot.snapshotId}）`, { todo: created });
        }
        if (args.action === 'update') {
          if (!args.id) throw new Error('update 需要提供 id');
          const updated = runtime.todos.update(args.id, {
            ...(args.title != null ? { title: args.title } : {}),
            ...(args.detail != null ? { detail: args.detail } : {}),
            ...(args.priority != null ? { priority: args.priority } : {}),
            ...(args.category != null ? { category: args.category } : {}),
            ...(args.boundSnapshotId != null ? { boundSnapshotId: args.boundSnapshotId } : {})
          });
          if (!updated) throw new Error(`未找到待办：${args.id}`);
          return okResult(`已更新待办「${updated.title}」`, { todo: updated });
        }
        if (args.action === 'remove') {
          if (!args.id) throw new Error('remove 需要提供 id');
          const removed = runtime.todos.remove(args.id);
          return okResult(removed ? `已删除待办 ${args.id}` : `未找到待办 ${args.id}`, { removed, id: args.id });
        }
        // reverify
        const state = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          includeUpstreamHealth: false
        });
        if (args.action === 'sync') {
          // buildDashboardState already creates a todo per unresolved gap code and
          // auto-closes resolved ones; just report the list.
          const open = state.todos.filter((t) => t.status === 'open');
          return okResult(
            `已按诊断同步待办：${open.length} 项未完成（快照 ${state.snapshot.snapshotId}）`,
            { snapshotId: state.snapshot.snapshotId, todos: state.todos }
          );
        }
        const todos = runtime.todos.reverifyAgainstReport(state.report, Boolean(args.autoCloseResolved));
        return okResult(`已基于快照 ${state.snapshot.snapshotId} 复验 ${todos.length} 条待办。`, {
          snapshotId: state.snapshot.snapshotId,
          todos
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 7. Serial rate-limited trade search
  registrar.registerTool(
    'search_trade',
    {
      title: 'Search PoE1/PoE2 trade market (rate-limited)',
      description:
        'Search poe.game.qq.com trade via poe-trade-mcp through a strict single-flight serial queue ' +
        '(shared with poe_appraisal, respecting 3 req / 5s limit). Defaults status="securable" on CN.',
      inputSchema: tradeSearchSchema
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveLeague = args.league ?? runtime.activeContextByGame[game]?.league ?? undefined;
        const result = await runtime.upstream.searchTrade({ ...args, game, league: effectiveLeague });
        const statText = result.currencyStats
          .map((c) => `${c.currency}: ${c.count}件 (最低 ${c.min} / 中位 ${c.median} / 最高 ${c.max})`)
          .join('；');
        const freshTag = result.freshness
          ? result.freshness.source === 'cache'
            ? `[缓存 · ${Math.max(1, Math.round(result.freshness.ageSec / 60))}分钟前${result.freshness.stale ? ' · 已超期' : ''} · 历史${result.freshness.historyCount}条]`
            : `[实时查询 · 历史${result.freshness.historyCount}条]`
          : '';
        const channelLabel = result.channel === 'currency_exchange' ? '国服通货交易所' : '市集搜索';
        const listingLines: string[] = [];
        if (result.channel !== 'currency_exchange' && result.listings.length > 0) {
          listingLines.push('\n## 返回候选商品明细（请直接在本地按策略/词缀类型/空前后缀筛选排序，给用户 Top-3 实货推荐）');
          for (const [idx, l] of result.listings.slice(0, 12).entries()) {
            const priceStr =
              l.price?.amount != null ? `${l.price.amount} ${l.price.currency ?? ''}`.trim() : '无标价';
            const title =
              l.item.name && l.item.name !== l.item.typeLine
                ? `${l.item.name}（${l.item.typeLine}）`
                : l.item.typeLine || l.item.baseType || '未知物品';
            const metaParts = [
              l.item.ilvl != null ? `iLvl ${l.item.ilvl}` : null,
              l.item.corrupted ? '已腐化' : '未腐化',
              l.item.affixes
                ? `前${l.item.affixes.prefixes}/${l.item.affixes.maxEach}·后${l.item.affixes.suffixes}/${l.item.affixes.maxEach}` +
                  (l.item.affixes.openPrefixes > 0 || l.item.affixes.openSuffixes > 0
                    ? `（${[
                        l.item.affixes.openPrefixes > 0 ? `空${l.item.affixes.openPrefixes}前` : null,
                        l.item.affixes.openSuffixes > 0 ? `空${l.item.affixes.openSuffixes}后` : null
                      ]
                        .filter(Boolean)
                        .join('/')}）`
                    : '（满前后缀）')
                : null,
              l.seller.account ? `卖家 @${l.seller.account}` : null,
              l.indexedAt ? `挂单 ${l.indexedAt}` : null
            ].filter(Boolean);

            const modGroups: string[] = [];
            if (l.item.implicitMods?.length) modGroups.push(`[基底] ${l.item.implicitMods.join(' / ')}`);
            if (l.item.enchantMods?.length) modGroups.push(`[附魔] ${l.item.enchantMods.join(' / ')}`);
            if (l.item.fracturedMods?.length) modGroups.push(`[分裂] ${l.item.fracturedMods.join(' / ')}`);
            if (l.item.explicitMods?.length) modGroups.push(`[原生] ${l.item.explicitMods.join(' / ')}`);
            if (l.item.craftedMods?.length) modGroups.push(`[工艺] ${l.item.craftedMods.join(' / ')}`);
            if (l.item.runeMods?.length) modGroups.push(`[符文] ${l.item.runeMods.join(' / ')}`);
            const modsStr =
              modGroups.length > 0
                ? modGroups.join(' ｜ ')
                : l.item.modsCn.length > 0
                  ? l.item.modsCn.join(' / ')
                  : '（无词缀明细）';

            listingLines.push(`#${idx + 1} [${priceStr}] ${title} | ${metaParts.join(' · ')}\n    ${modsStr}`);
          }
        }
        const summary = [
          `${channelLabel} [${result.game.toUpperCase()} / ${result.league ?? '?'}] ${freshTag}：共匹配 ${result.total} 条，返回 ${result.returned} 条。`,
          statText ? `分币种行情：${statText}` : '暂无明确标价统计。',
          result.tradeUrl ? `市集链接：${result.tradeUrl}` : null,
          ...(result.notes && result.notes.length > 0 ? result.notes.map((n) => `说明：${n}`) : []),
          ...listingLines
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(summary, result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 8. Item appraisal tools (poe_appraisal — shares serial market lock with trade!)
  registrar.registerTool(
    'list_appraisable_items',
    {
      title: 'List rare items available for appraisal (PoE1)',
      description:
        'List rare items from local snapshot (equipment or stash) available for market valuation via poe_appraisal. ' +
        'Currently PoE1 only (PoE2 appraisal planned).',
      inputSchema: {
        game: gameEnum,
        scope: z.enum(['equipment', 'stash', 'all']).optional(),
        base: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional()
      }
    },
    async (args) => {
      try {
        const ctx = runtime.activeContextByGame[(args.game ?? 'poe1') as GameId];
        const res = await runtime.upstream.listAppraisableItems({
          ...args,
          snapshot: ctx?.snapshotId
        });
        const summary = `可估价稀有物品 (${res.scope}, 快照 ${res.snapshotId ?? '?'})：共 ${res.count} 件，返回 ${res.items.length} 件。`;
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'appraise_item',
    {
      title: 'Appraise equipped/stash item market value (PoE1)',
      description:
        'Estimate what one of your items is worth using poe_appraisal (stratified base pool + mod price drivers + snipe check). ' +
        'Shares the single-flight market rate-limit lock with search_trade. Currently PoE1 only.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional().describe('Equipment slot, e.g. Ring2 / Gloves / Boots / Helm'),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional().describe('lift (default, fast) or probe (deep per-mod probe, slower on cold base)'),
        mode: z.enum(['and', 'overlap']).optional(),
        depth: z.number().int().min(1).max(20).optional(),
        poolSize: z.number().int().min(20).max(200).optional(),
        sampleSize: z.number().int().min(1).max(10).optional(),
        refresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.appraiseItem(args);
        const annotation = runtime.annotations.recordAppraisal(res, args.itemKey);
        const est = res.estimate;
        const priceHeadline =
          est.price != null ? `${est.price} ${est.currency ?? ''}`.trim() : '无法定阶';
        const label = est.label ? `（${est.label}）` : '';
        const summary = [
          `估价结果：${res.target.name || res.target.baseType || res.target.slot || '目标装备'} → **${priceHeadline}** ${label}`,
          `价格区间：${est.range[0] ?? '?'} ~ ${est.range[1] ?? '?'} ${est.currency ?? ''} | 同档 ${res.comparableCount} 件 / 宽松 ${res.looseCount} 件（池 ${res.pool.count}/${res.pool.total}${res.pool.cached ? ' 缓存命中' : ' 首次建池'}）`,
          annotation ? `已自动同步标注状态：${annotation.status} (${formatShortPrice(annotation.market) ?? priceHeadline})` : null,
          res.effectiveMods.length ? `生效词缀：${res.effectiveMods.join('；')}` : null,
          res.note ? `备注：${res.note}` : null
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(summary, { ...res, annotation } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 8b. 1:1 Stash/Bag/Equipment Layout + 4-State Item Annotations
  const evalStatusEnum = z
    .enum(['high_price', 'useful', 'useless', 'unevaluated'])
    .describe('4-state evaluation tag: high_price(高价格) | useful(有用) | useless(无效) | unevaluated(未评估)');

  registrar.registerTool(
    'get_stash_layout',
    {
      title: 'Get 1:1 stash/bag/equipment layout with evaluation badges',
      description:
        'Fetch 1:1 in-game grid coordinates (x/y/w/h, icons, locationText) from poe-character-mcp stash_map ' +
        'for one stash tab + 12x5 bag + equipment, overlaid with 4-state item evaluation annotations.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        tab: z.union([z.string(), z.number()]).optional().describe('Stash tab index or name substring'),
        includeEmpty: z.boolean().optional(),
        scanMode: z
          .enum(['cached', 'current', 'all_pages'])
          .optional()
          .describe('PoE2 only: cached(默认读本地多页缓存,不抢鼠标) | current(实时读当前页+背包) | all_pages(自动翻页全量扫描)')
      }
    },
    async (args) => {
      try {
        const layout = await runtime.loadStashLayout(args);
        const tabLabel = layout.activeTab
          ? `仓库页「${layout.activeTab.name ?? `#${layout.activeTab.index}`}」(${layout.activeTab.itemCount} 件)`
          : '无仓库页';
        const ann = layout.counts.annotated;
        const summary = [
          `1:1 布局 [${layout.game.toUpperCase()} / 快照 ${layout.snapshotId}]：${tabLabel}，背包 ${layout.counts.inventoryItems} 件，装备 ${layout.counts.equipment} 件。`,
          `已评估标注汇总：高价格 ${ann.high_price} | 有用 ${ann.useful} | 无效 ${ann.useless}`
        ].join('\n');
        return okResult(summary, layout as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 8c. PoE2 live item reader (current stash page + 12x5 bag, screen-read)
  registrar.registerTool(
    'poe2_read_items',
    {
      title: 'PoE2 live read: stash page(s), folder subpages & 12x5 inventory (screen)',
      description:
        'PoE2 没有公开仓库/背包 API：通过本地提权屏幕读取器（PoE2ItemReader.ps1，支持键鼠/手柄双模式指纹自动识别）读取游戏内仓库与 12x5 背包物品。' +
        '支持单页读取、多页自动翻页（allPages）、仅列页表（listPages）、以及文件夹子页列举/点击读取（listSubpages / clickSubpage）。' +
        '实扫结果会自动合并写入本地多页缓存，供「装备与布局」面板秒开切换。支持 dryRun（不动鼠标）与 image（离线截图测试）。',
      inputSchema: {
        target: z.enum(['inventory', 'stash', 'both']).optional().describe('inventory | stash | both（默认 both）'),
        page: z.string().optional().describe('当前仓库页名（匹配 reader_layouts.json 的键；不传则自动识别或用 profile）'),
        layout: z.string().optional().describe('直接指定布局名'),
        maxCells: z.number().int().min(1).max(200).optional(),
        dryRun: z.boolean().optional().describe('仅检测格子（不动鼠标）'),
        image: z.string().optional().describe('离线：用已有截图代替实时抓图（测试）'),
        allPages: z.boolean().optional().describe('多页：自动翻页读取所有普通(12x12)页（键鼠 V 列表/手柄滚轮），特殊页跳过'),
        listPages: z.boolean().optional().describe('只列标签：OCR 名字 + 行坐标 + 当前选中行'),
        maxPages: z.number().int().min(1).max(50).optional().describe('allPages 最多扫几页'),
        listSubpages: z.boolean().optional().describe('文件夹页：仅 OCR 子页面卡片（名字与坐标）'),
        clickSubpage: z.string().optional().describe('文件夹页：点击指定子页（名字如 "24" 或坐标 "x,y"）后再读取')
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.readPoe2Items({
          target: args.target ?? 'both',
          page: args.page,
          layout: args.layout,
          maxCells: args.maxCells,
          dryRun: args.dryRun,
          image: args.image,
          allPages: args.allPages,
          listPages: args.listPages,
          maxPages: args.maxPages,
          listSubpages: args.listSubpages,
          clickSubpage: args.clickSubpage,
          timeoutMs: args.allPages ? 900000 : 300000
        });
        const lines: string[] = [];
        lines.push(res.ok ? 'PoE2 实时读取完成' : `PoE2 实时读取失败：${(res.errors ?? []).join('; ')}`);
        if (res.profile?.name) {
          lines.push(
            `界面模式：${res.profile.name}${res.profile.dist != null ? ` (fp dist=${res.profile.dist})` : ''}`
          );
        }
        if (res.stash) {
          const st = res.stash;
          lines.push(
            `仓库页「${st.page || st.layout || '?'}」 布局 ${st.layout ?? '?'} (${st.cols ?? '?'}×${st.rows ?? '?'})：` +
              `检出 ${st.detected ?? 0} 格，读到 ${st.items?.length ?? 0} 件` +
              `${st.error ? `（${st.error}）` : ''}`
          );
        }
        if (res.inventory) {
          const inv = res.inventory;
          lines.push(`背包 12×5：检出 ${inv.detected ?? 0} 格，读到 ${inv.items?.length ?? 0} 件`);
        }
        if (args.listPages && res.tablist && typeof res.tablist === 'object') {
          const rows = Array.isArray((res.tablist as { rows?: unknown[] }).rows)
            ? ((res.tablist as { rows: Array<{ i?: number; name?: string }> }).rows)
            : [];
          lines.push(`页表列表（${rows.length} 行）：${rows.map((r) => `${r.i ?? ''}:${r.name ?? ''}`).join('、')}`);
        }
        if (args.listSubpages && Array.isArray(res.subpages)) {
          lines.push(
            `文件夹子页（${res.subpages.length} 个）：${res.subpages.map((s) => `${s.name}(${s.x},${s.y})`).join('、')}`
          );
        }
        const pages = Array.isArray(res.pages) ? res.pages : [];
        if (pages.length > 0) {
          const okPages = pages.filter((p) => !p.skipped && !p.error);
          const skipPages = pages.filter((p) => p.skipped);
          const errPages = pages.filter((p) => p.error);
          lines.push(`多页扫描：成功 ${okPages.length} 页 / 跳过 ${skipPages.length} 页${errPages.length ? ` / 失败 ${errPages.length} 页` : ''}`);
          for (const p of okPages) {
            const pitems = Array.isArray(p.items) ? p.items.length : 0;
            lines.push(`  · [普通页] ${p.name}：检出 ${p.detected ?? 0} 格，读到 ${pitems} 件`);
          }
          for (const p of errPages) {
            lines.push(`  · [失败] ${p.name}（${p.error}${p.detail ? `: ${p.detail}` : ''}）`);
          }
          if (skipPages.length > 0) {
            lines.push(`  · [跳过特殊/文件夹页] ${skipPages.map((p) => p.name).join('、')}`);
          }
        }
        const sample = [...(res.stash?.items ?? []), ...(res.inventory?.items ?? [])].slice(0, 12);
        for (const it of sample) {
          lines.push(
            `  · ${it.rarity ?? ''} ${it.name ?? ''} / ${it.base ?? ''} ilvl ${it.ilvl ?? '?'} @ r${it.row} c${it.col}`
          );
        }
        if (
          sample.length === 0 &&
          pages.length === 0 &&
          !args.listPages &&
          !args.listSubpages &&
          res.ok &&
          !args.dryRun
        ) {
          lines.push('（没有读到物品文本；确认游戏窗口在前台、仓库页已打开且布局已标定）');
        }
        return okResult(lines.join('\n'), res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'annotate_item',
    {
      title: 'Annotate an item (high_price / useful / useless / unevaluated)',
      description:
        'Record 4-state evaluation status plus optional build reason or manual market valuation on an itemKey. ' +
        'Immediately reflected on the 1:1 stash/bag/equipment grid.',
      inputSchema: {
        itemKey: z.string().min(1),
        game: gameEnum,
        status: evalStatusEnum,
        reason: z.string().optional().describe('Why this item is useful / craft base / sell candidate'),
        role: z.enum(['core', 'craft_base', 'upgrade_candidate', 'keep_material', 'sell_candidate', 'junk']).optional(),
        goalId: z.string().optional(),
        price: z.number().optional().describe('Optional manual market price'),
        currency: z.string().optional().describe('Optional manual price currency (divine/chaos/...)')
      }
    },
    async (args) => {
      try {
        const now = new Date().toISOString();
        const saved = runtime.annotations.upsert({
          itemKey: args.itemKey,
          game: args.game ?? 'poe1',
          status: args.status as ItemEvalStatus,
          build:
            args.reason !== undefined || args.role !== undefined
              ? {
                  role: args.role,
                  goalId: args.goalId,
                  reason: args.reason ?? '',
                  updatedAt: now
                }
              : undefined,
          market:
            args.price !== undefined
              ? {
                  price: args.price,
                  currency: args.currency ?? 'divine',
                  appraisedAt: now,
                  source: 'manual'
                }
              : undefined
        });
        return okResult(`已标注物品 \`${saved.itemKey.slice(0, 10)}...\` → **${saved.status}**`, {
          annotation: saved
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'list_annotations',
    {
      title: 'List evaluated/annotated items',
      description: 'List items annotated as high_price, useful, or useless.',
      inputSchema: {
        game: gameEnum,
        status: evalStatusEnum.optional()
      }
    },
    async (args) => {
      try {
        const items = runtime.annotations.list({
          game: args.game,
          status: args.status as ItemEvalStatus | undefined
        });
        const summary =
          items.length === 0
            ? '暂无已标注物品。'
            : items
                .slice(0, 20)
                .map(
                  (a) =>
                    `- [${a.status}] \`${a.itemKey.slice(0, 10)}\` ${formatShortPrice(a.market) ? `(${formatShortPrice(a.market)})` : ''} ${a.build?.reason ?? ''}`.trim()
                )
                .join('\n');
        return okResult(summary, { count: items.length, annotations: items });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 9. Upstream status tool
  registrar.registerTool(
    'upstream_status',
    {
      title: 'Check upstream MCP status',
      description: 'Inspect connectivity & status of poe-character-mcp, poe-trade-mcp, and poe_appraisal + shared market queue.',
      inputSchema: {}
    },
    async () => {
      try {
        const health = await runtime.upstream.getHealthSummary();
        const text = [
          `- poe-character-mcp: ${health.characterMcp.connected ? 'OK' : 'ERR'} (PoE1=${health.characterMcp.poe1Latest ?? 'none'}, PoE2=${health.characterMcp.poe2Latest ?? 'none'})`,
          `- poe-trade-mcp: ${health.tradeMcp.connected ? 'OK' : 'ERR'} (PoE1=${health.tradeMcp.poe1League ?? '?'}, PoE2=${health.tradeMcp.poe2League ?? '?'})`,
          `- poe-appraisal-mcp: ${health.appraisalMcp.connected ? 'OK' : 'ERR'} (PoE1 only, snapshot=${health.appraisalMcp.snapshotId ?? 'none'}, items=${health.appraisalMcp.itemCount ?? 0})`,
          `- pob-calc-mcp: ${health.pobCalcMcp?.connected ? 'OK' : 'ERR'} (PoB1=${health.pobCalcMcp?.poe1Available ? (health.pobCalcMcp.poe1Loaded ?? 'ready') : 'missing'}, PoB2=${health.pobCalcMcp?.poe2Available ? (health.pobCalcMcp.poe2Loaded ?? 'ready') : 'missing'})`
        ].join('\n');
        return okResult(text, health as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 10. PoB real calculation: sync snapshot XML via character-mcp, item diff, mod sim, and combat supplements
  registrar.registerTool(
    'sync_pob_calc',
    {
      title: 'Export current snapshot to PoB XML and run real calculation',
      description:
        'Use poe-character-mcp pob_export on the latest (or specified) PoE1 snapshot and immediately calculate exact resistances, EHP, MaxHit, and DPS via pob-calc-mcp with any saved local combat supplements.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        goalId: z.string().optional(),
        mainSkill: z.string().optional().describe('Optional main skill override (CN/EN) for pob_export')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
        const goals = runtime.loadAllGoals();
        const resolvedGoal = selectGoalForCharacter(goals, game, snap.character.name, args.goalId);
        const mainSkill = args.mainSkill?.trim() || resolvedGoal.mainSkill || null;
        // A historical snapshot or explicit mainSkill must be exported fresh: the PoB file name is the
        // character's, so resolveSnapshotPobXml would happily return today's XML
        // and we would record today's numbers against an old snapshot id.
        const explicitSnapshot = Boolean((args.snapshot && args.snapshot !== 'latest') || mainSkill);
        let xmlPath: string | null;
        if (explicitSnapshot) {
          const exported = await runtime.upstream.exportCharacterPobXml(
            snap.snapshotId,
            game,
            snap.character.name,
            mainSkill
          );
          xmlPath = exported.ok ? exported.path : null;
        } else {
          xmlPath = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
        }
        if (!xmlPath) {
          throw new Error(`未能从 poe-character-mcp 导出快照 ${snap.snapshotId} 的 PoB XML`);
        }
        const dashboard = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: snap.snapshotId,
          includeUpstreamHealth: true
        });
        const pm = dashboard.report.pobCalc?.metrics;
        // Opportunistic metric cache: every real calculation lands in the warehouse
        // so the history curves read the numbers instead of recomputing them.
        let metricsCached: string | null = null;
        if (pm) {
          try {
            let xmlHash: string | undefined;
            try {
              xmlHash = createHash('sha256').update(fs.readFileSync(xmlPath)).digest('hex').slice(0, 16);
            } catch {
              xmlHash = undefined;
            }
            const recorded = await runtime.upstream.recordPobMetrics({
              snapshot: snap.snapshotId,
              characterName: snap.character.name,
              source: 'synced_calc',
              ...(xmlHash ? { xmlHash } : {}),
              metrics: {
                dps: pm.primaryDps,
                dpsSource: pm.primaryDpsSource,
                ehp: pm.defence.totalEhp,
                life: pm.defence.life,
                energyShield: pm.defence.energyShield,
                physMaxHit: pm.defence.physMaxHit,
                resistances: {
                  fire: pm.resistances.fire,
                  cold: pm.resistances.cold,
                  lightning: pm.resistances.lightning,
                  chaos: pm.resistances.chaos
                }
              }
            });
            metricsCached = recorded && recorded.ok ? 'cached' : 'record failed';
          } catch (error) {
            metricsCached = `record failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        const summary = pm
          ? [
              `[PoB 实算已同步快照 ${snap.snapshotId}] XML=${xmlPath}`,
              `抗性(面板/总计)：火 ${pm.resistances.fire}(${pm.resistances.fireTotal ?? '?'}) / 冰 ${pm.resistances.cold}(${pm.resistances.coldTotal ?? '?'}) / 雷 ${pm.resistances.lightning}(${pm.resistances.lightningTotal ?? '?'}) / 混 ${pm.resistances.chaos}(${pm.resistances.chaosTotal ?? '?'})`,
              `血盾 ${pm.defence.life}/${pm.defence.energyShield} | EHP ${pm.defence.totalEhp.toLocaleString()} | 物承伤 ${pm.defence.physMaxHit.toLocaleString()} | DPS(${pm.primaryDpsSource}) ${pm.primaryDps.toLocaleString()}`,
              metricsCached ? `历史指标：${metricsCached}` : ''
            ]
              .filter(Boolean)
              .join('\n')
          : `已导出 ${xmlPath}，但 pob-calc-mcp 未返回结果`;
        return okResult(summary, { xmlPath, dashboard, metricsCached });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'sync_cluster_nodes',
    {
      title: '自动推导星团被动节点 id（走 PoB 自己的角色导入）并写回侧表',
      description:
        '星团珠宝的被动节点在 PoB 里是动态 id（65536 + 每实例 hash），手拼的 XML 表达不了，导出的构建会静默丢掉所有星团点。' +
        '此工具：导出当前快照 XML → 取原始 passives 载荷（hashes_ex + jewel_data）→ 让 pob-calc-mcp 在无头 PoB 里跑 ' +
        'ImportPassiveTreeAndJewels 重建星团子图 → 读出 PoB 分配的动态 id 写进侧表 extraTreeNodes → 重新导出，使 XML 带上星团节点。' +
        '换星团珠宝/插槽后跑一次即可，不需要手工抄 id。',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        characterName: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (game !== 'poe1') {
          throw new Error('PoE2 暂未支持星团节点推导');
        }
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
        const characterName = args.characterName ?? snap.character.name;
        const xmlPath = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
          characterName,
          snapshotGeneratedAt: snap.generatedAt
        });
        if (!xmlPath) {
          throw new Error(`未能从 poe-character-mcp 导出快照 ${snap.snapshotId} 的 PoB XML`);
        }
        const raw = await runtime.upstream.getRawPassives(snap.snapshotId);
        if (!raw.json) {
          throw new Error('拿不到原始 passives 载荷（passives_raw 返回空）');
        }
        const derived = await runtime.upstream.derivePobClusterNodes({
          game,
          xmlPath,
          passivesJson: raw.json,
          className: snap.character.className,
          league: snap.character.league ?? 'Standard',
          level: snap.character.level
        });
        const ids = [...derived.allocatedIds].sort((a, b) => a - b);
        if (ids.length === 0) {
          return okResult(
            [
              `没有推导出星团节点（${characterName} @ ${snap.snapshotId}）`,
              `PoB 导入结果：${JSON.stringify(derived.importInfo ?? null)}`,
              `已插星团 socket：${(derived.subgraphSockets ?? []).map((s) => `${s.socketId}[${s.nodes.length}]`).join(', ') || '无'}`,
              '如果号上确实有星团珠宝，把这段贴给我；否则说明当前没有可分配的星团被动。'
            ].join('\n'),
            { xmlPath, derived }
          );
        }
        const before = await runtime.upstream.getCharacterSupplement(game, characterName, snap.snapshotId);
        const previous = before?.extraTreeNodes ?? [];
        const saved = await runtime.upstream.saveCharacterSupplement({
          game,
          characterName,
          snapshot: snap.snapshotId,
          extraTreeNodes: ids
        });
        const reExport = await runtime.upstream.exportCharacterPobXml(snap.snapshotId);
        const changed = JSON.stringify([...previous].sort((a, b) => a - b)) !== JSON.stringify(ids);
        const summary = [
          `[星团节点已自动推导] ${characterName} @ ${snap.snapshotId}`,
          `分配节点 id：${ids.join(', ')}（PoB 生成 ${derived.nodeIds.length} 个，导入 ${derived.importInfo?.ok ? 'OK' : '失败'}）`,
          changed ? `侧表已更新（原 ${previous.length} 个 → ${ids.length} 个）` : '侧表无变化',
          saved.ok ? `侧表文件：${saved.file}` : `侧表写入失败：${saved.error}`,
          reExport.ok ? `已重新导出：${reExport.path}` : `重新导出失败：${reExport.publishedTo ?? '?'}`,
          '下次 pob_export / sync_pob_calc 会自动带上这些节点。'
        ].join('\n');
        return okResult(summary, { xmlPath, ids, derived, saved, reExport });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 11. Character history (data + SQL live in poe-character-mcp; these are entries)
  registrar.registerTool(
    'session_check',
    {
      title: '检查国服登录态（POESESSID）',
      description:
        '读取本机 PoE1 流水线的 session.txt 状态：是否已保存、写入时间、最近一次抓取的 401 记录，并给出本机保存页。' +
        '返回里永远没有 cookie 值。传 probe=true 会做一次真实网络校验（1 次交易 API 请求），确认 cookie 是否仍然有效。',
      inputSchema: {
        probe: z.boolean().optional().describe('做一次真实网络校验（市集 API），确认 cookie 是否仍有效')
      }
    },
    async (args) => {
      try {
        let status = runtime.readSessionStatus();
        let probe: Record<string, unknown> | null = null;
        if (args.probe) {
          if (!status.present) {
            probe = { ok: false, message: '没有 session.txt，无法校验' };
          } else {
            try {
              await runtime.upstream.getMyMarket({
                game: 'poe1',
                mode: 'listings',
                limit: 1,
                cacheMode: 'live'
              });
              probe = { ok: true, message: '市集 API 可访问，cookie 有效' };
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              probe = { ok: false, message };
              if (/AUTH_EXPIRED|HTTP 401|Unauthorized/i.test(message)) {
                status = { ...status, expired: true, hint: '登录态已过期（网络校验返回 401），请更新 POESESSID' };
              }
            }
          }
        }
        const lines = [
          `登录态：${!status.present ? '未配置' : status.expired ? '已过期' : '正常'}`,
          `session.txt：${status.sessionFile ?? '（未定位）'}`,
          `写入时间：${status.savedAt ?? '（无）'}`,
          status.targetCharacter
            ? `配置目标角色：${status.targetCharacter}（POESESSID 是账号级的，不带角色；换角色要改 config 或抓取时指定）`
            : null,
          status.accountName
            ? `配置账号：${status.accountName}${status.league ? ` · ${status.league}` : ''}（换账号要改这里；cookie 只决定"登录态是否有效"）`
            : null,
          status.lastFailure ? `最近失败：${status.lastFailure.snapshotId ?? '?'} · ${status.lastFailure.error ?? ''}` : null,
          probe ? `网络校验：${probe.ok ? '通过' : '失败'} · ${String(probe.message ?? '')}` : null,
          `登录页：${status.loginUrl}`,
          `更新入口：侧边栏角色页「更新登录态」（Antigravity 原地更新 / DSH /poe/session / Standalone /session）`,
          `提示：${status.hint}`
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(lines, { status, probe });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'switch_account',
    {
      title: '切换流水线目标账号',
      description:
        'PoE1 only：把流水线 config 里的 accountName（可选 characterName/league）切到指定账号。' +
        'POESESSID 是账号级凭证，而角色列表接口在有效会话下可以查询任意 accountName —— ' +
        '所以「当前是哪个账号」完全由这个配置决定，换账号必须改它（浏览器换号后重新贴 cookie 不会自动改）。',
      inputSchema: {
        accountName: z.string().min(1).describe('目标账号，如 PowerOWM#0380'),
        characterName: z.string().optional().describe('同时切换目标角色'),
        league: z.string().optional().describe('同时切换赛季，如 S31赛季 / 永久')
      }
    },
    async (args) => {
      try {
        const res = runtime.updatePipelineAccount({
          accountName: args.accountName,
          characterName: args.characterName,
          league: args.league
        });
        if (!res.ok) return errResult(new Error(res.error ?? '切换失败'));
        return okResult(
          `已切换：账号 ${res.accountName} · 角色 ${res.characterName ?? '（未改）'} · 赛季 ${res.league ?? '（未改）'}`,
          res
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'character_timeline',
    {
      title: '角色快照时间线（含变化摘要）',
      description:
        '从 poe-character-mcp 读取某角色最近的快照时间线（PoE1 走长期仓库 SQL，含非绑定 D/C；PoE2 走 WeGame 本地历史 JSONL，含天赋/技能/装备槽位，以及 WeGame 赛季通货累计 神圣/崇高）。',
      inputSchema: {
        game: gameEnum,
        characterName: z.string().optional().describe('角色名；默认当前/最新角色'),
        limit: z.number().int().min(2).max(60).optional().describe('返回几个快照（默认 10，新→旧）')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveCharacter = args.characterName ?? runtime.activeContextByGame[game]?.characterName ?? undefined;
        const res = await runtime.upstream.getCharacterTimeline({
          game,
          characterName: effectiveCharacter,
          limit: args.limit
        });
        // Older PoE2 snapshots predate the season-currency capture, so their rows have
        // no divine/exalted and the wealth curve looks empty. Enrich the newest row
        // from the live helper totals and mark the source so the chart is honest.
        if (game === 'poe2' && res && typeof res === 'object') {
          const rows = Array.isArray((res as Record<string, unknown>).snapshots)
            ? ((res as Record<string, unknown>).snapshots as Array<Record<string, unknown>>)
            : null;
          if (rows && rows.length > 0 && rows[0].divine == null) {
            try {
              const wealthRes = await runtime.upstream.getPoe2Wealth({ characterName: effectiveCharacter });
              const wealth = (wealthRes?.wealth ?? wealthRes) as {
                divine?: number | null;
                exalted?: number | null;
              } | null;
              const divine = wealth?.divine ?? null;
              const exalted = wealth?.exalted ?? null;
              if (divine != null || exalted != null) {
                rows[0].divine = divine;
                rows[0].exalted = exalted;
                rows[0].wealthSource = 'live-latest';
              }
            } catch {
              /* best effort only */
            }
          }
        }
        return okResult(String(res?.text ?? ''), res as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'character_diff',
    {
      title: '两个快照的差异（装备/天赋/宝石/通货）',
      description:
        '对比同一角色的两次快照（PoE1 / PoE2）：装备槽变化（含互换识别）、天赋点入与退出、技能/宝石变化、通货增减（仅 PoE1）。默认「最新 vs 上一个」。纯本地读取。',
      inputSchema: {
        game: gameEnum,
        characterName: z.string().optional().describe('角色名；默认当前/最新角色'),
        from: z.string().optional().describe('旧快照 id（默认倒数第二个）'),
        to: z.string().optional().describe('新快照 id（默认最新）')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveCharacter = args.characterName ?? runtime.activeContextByGame[game]?.characterName ?? undefined;
        const res = await runtime.upstream.getCharacterDiff({
          game,
          characterName: effectiveCharacter,
          from: args.from,
          to: args.to
        });
        return okResult(String(res?.text ?? ''), res as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'manage_pob_supplements',
    {
      title: 'Read or save local PoB combat supplements (spectres, AG, custom mods)',
      description:
        'Persist character-scoped non-API combat assumptions (spectres, Animate Guardian gear, Wicker/Mercenary buffs, PoB Custom Modifiers, and Config tab inputs) locally so snapshot refreshes never overwrite them.',
      inputSchema: {
        action: z.enum(['get', 'save']),
        game: gameEnum,
        characterName: z.string().min(1),
        customMods: z.array(z.string()).optional(),
        configInputs: z.record(z.union([z.boolean(), z.number(), z.string()])).optional(),
        entities: z
          .object({
            spectres: z
              .array(z.union([z.string(), z.object({ id: z.string(), name: z.string().nullable().optional() })]))
              .optional(),
            animateGuardian: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.string(),
                    name: z.string().nullable().optional(),
                    itemText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            graftOrMerc: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.enum(['Head', 'Torso', 'Upper Limb', 'Lower Limb']),
                    name: z.string(),
                    ilvl: z.number().nullable().optional(),
                    modSummary: z.string().nullable().optional(),
                    rawText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            pantheon: z.string().optional(),
            weaponSetNotes: z.string().optional(),
            spiritNotes: z.string().optional()
          })
          .optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (args.action === 'get') {
          const upstream = await runtime.upstream.getCharacterSupplement(game, args.characterName);
          const item = upstream ?? runtime.pobSupplements.get(game, args.characterName);
          return okResult(
            item ? JSON.stringify(item, null, 2) : `尚未保存 ${game}:${args.characterName} 的角色补充配置。`,
            { supplement: item, source: upstream ? 'poe-character-mcp' : 'local_fallback' }
          );
        }
        const syncRes = await runtime.upstream.saveCharacterSupplement({
          game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const saved = runtime.pobSupplements.upsert({
          game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        return okResult(
          `已保存 ${saved.key} 的角色补充配置（${syncRes.ok ? `已写入 poe-character-mcp 侧表${syncRes.file ? `: ${syncRes.file}` : ''}` : `仅本地缓存；character-mcp 写入失败: ${syncRes.error ?? '未知错误'}`}；${saved.customMods.length} 条自定义词缀，${Object.keys(saved.configInputs).length} 项 Config 开关）。`,
          { supplement: saved, syncedUpstream: syncRes.ok, upstreamFile: syncRes.file, upstreamError: syncRes.error }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'pob_diff_item',
    {
      title: 'Simulate equipping a candidate item in local PoB',
      description:
        'Run exact zero-mutation Path of Building (PoB1/PoB2) calculation via pob-calc-mcp on the current snapshot exported by poe-character-mcp.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        slotName: z.string().optional(),
        itemText: z.string().min(5)
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const res = await runtime.upstream.diffPobItem({
          game,
          xmlPath,
          slotName: args.slotName,
          itemText: args.itemText
        });
        const d = res.delta;
        const summary = [
          `[PoB 替换实算 · ${res.slotName} · ${res.calcMs}ms] ${res.replacedItem?.name ?? '空'} -> ${res.candidateItem.name}`,
          `ΔDPS ${d.primaryDps >= 0 ? '+' : ''}${d.primaryDps} (${d.primaryDpsPct != null ? `${d.primaryDpsPct >= 0 ? '+' : ''}${d.primaryDpsPct}%` : 'n/a'}) | ΔEHP ${d.totalEhp >= 0 ? '+' : ''}${d.totalEhp} | ΔPhysMaxHit ${d.physMaxHit >= 0 ? '+' : ''}${d.physMaxHit} | ΔLife ${d.life >= 0 ? '+' : ''}${d.life}`,
          `替换后抗性：火 ${res.after.resistances.fire} / 冰 ${res.after.resistances.cold} / 雷 ${res.after.resistances.lightning} / 混 ${res.after.resistances.chaos}`
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'pob_simulate_mod',
    {
      title: 'Simulate adding/replacing a mod or quality in local PoB',
      description:
        'Run exact local PoB calculation on the current snapshot exported by poe-character-mcp, simulating adding/replacing English mod lines or quality on an equipped slot.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        slotName: z.string().min(1),
        addMods: z.array(z.string()).optional(),
        replaceMods: z.array(z.object({ match: z.string(), with: z.string() })).optional(),
        quality: z.number().int().min(0).max(30).optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const res = await runtime.upstream.simulatePobMod({
          game,
          xmlPath,
          slotName: args.slotName,
          addMods: args.addMods,
          replaceMods: args.replaceMods,
          quality: args.quality
        });
        const d = res.delta;
        const summary = [
          `[PoB 改词实算 · ${res.slotName} · ${res.calcMs}ms] ${res.originalItem.name}`,
          `ΔDPS ${d.primaryDps >= 0 ? '+' : ''}${d.primaryDps} | ΔEHP ${d.totalEhp >= 0 ? '+' : ''}${d.totalEhp} | ΔLife ${d.life >= 0 ? '+' : ''}${d.life} | Δ总抗 火${d.fireResistTotal >= 0 ? '+' : ''}${d.fireResistTotal} 冰${d.coldResistTotal >= 0 ? '+' : ''}${d.coldResistTotal} 雷${d.lightningResistTotal >= 0 ? '+' : ''}${d.lightningResistTotal} 混${d.chaosResistTotal >= 0 ? '+' : ''}${d.chaosResistTotal}`
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // App-only zero-token tools (hidden from model, callable only via app.callServerTool)
  // -------------------------------------------------------------------------
  registrar.registerTool(
    'app_load_state',
    {
      title: 'App internal state reload',
      description: 'Zero-token dashboard state reload for the MCP App UI.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        // Callers that omit `game` get the panel's last active game, so a PoE2 user
        // does not have to switch away from PoE1 on every open.
        const rememberedGame = runtime.uiState.read().ui?.activeGame;
        const game: GameId =
          args.game ?? (rememberedGame === 'poe1' || rememberedGame === 'poe2' ? rememberedGame : 'poe1');
        let state: Awaited<ReturnType<typeof runtime.buildDashboardState>>;
        try {
          state = await runtime.buildDashboardState({
            game,
            goalId: args.goalId,
            snapshot: args.snapshot,
            includeUpstreamHealth: true
          });
        } catch (error) {
          // A snapshot remembered by the UI can disappear (failed fetch, cleanup).
          // Falling back to the latest snapshot beats an UPSTREAM_ERROR dead end.
          const message = error instanceof Error ? error.message : String(error);
          if (!args.snapshot || !/unknown snapshot/i.test(message)) throw error;
          state = await runtime.buildDashboardState({
            game,
            goalId: args.goalId,
            includeUpstreamHealth: true
          });
        }
        return okResult('ok', state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_passive_tree_map',
    {
      title: 'App passive tree geometry',
      description: 'Zero-token passive-tree map (node positions + adjacency + allocated ids) for the panel.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const rememberedGame = runtime.uiState.read().ui?.activeGame;
        const game: GameId =
          args.game ?? (rememberedGame === 'poe1' || rememberedGame === 'poe2' ? rememberedGame : 'poe1');
        const payload = await runtime.upstream.getPassiveTreeMap(game, args.snapshot);
        return okResult('ok', payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_toggle_todo',
    {
      title: 'App toggle TODO',
      description: 'Zero-token TODO checkbox persistence.',
      inputSchema: {
        id: z.string(),
        status: z.enum(['open', 'done']).optional(),
        snapshotId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const updated = runtime.todos.toggle(args.id, args.status, args.snapshotId);
        if (!updated) throw new Error(`TODO not found: ${args.id}`);
        return okResult('ok', { todo: updated });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_add_todo',
    {
      title: 'App add TODO',
      description: 'Zero-token TODO creation from UI.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']),
        goalId: z.string(),
        title: z.string().min(1),
        detail: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        category: z.string().optional(),
        gapCode: z.string().optional(),
        boundSnapshotId: z.string()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const created = runtime.todos.add(args);
        return okResult('ok', { todo: created });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_delete_todo',
    {
      title: 'App delete TODO',
      description: 'Zero-token TODO deletion from UI.',
      inputSchema: { id: z.string() },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const removed = runtime.todos.remove(args.id);
        return okResult('ok', { removed, id: args.id });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_search_trade',
    {
      title: 'App serial trade search',
      description: 'Zero-token rate-limited trade search triggered from UI.',
      inputSchema: tradeSearchSchema,
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveLeague = args.league ?? runtime.activeContextByGame[game]?.league ?? undefined;
        const result = await runtime.upstream.searchTrade({ ...args, game, league: effectiveLeague });
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_list_appraisable',
    {
      title: 'App list appraisable items',
      description: 'Zero-token list of rare equipment/stash items for PoE1 appraisal.',
      inputSchema: {
        game: gameEnum,
        scope: z.enum(['equipment', 'stash', 'all']).optional(),
        base: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const result = await runtime.upstream.listAppraisableItems(args);
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_appraise_item',
    {
      title: 'App appraise item',
      description: 'Zero-token item appraisal via poe_appraisal sharing the serial market queue.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional(),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional(),
        refresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const ctx = runtime.activeContextByGame[(args.game ?? 'poe1') as GameId];
        const result = await runtime.upstream.appraiseItem({
          ...args,
          snapshot: ctx?.snapshotId,
          league: ctx?.league ?? undefined
        });
        const annotation = runtime.annotations.recordAppraisal(result, args.itemKey);
        return okResult('ok', { ...result, annotation } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_start_appraisal',
    {
      title: 'App start async appraisal job',
      description:
        'Start an asynchronous item appraisal job through the shared serial market queue so cold-cache ' +
        'base pools never hit host RPC timeouts (40001). Poll with app_poll_appraisal.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional(),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional(),
        poolSize: z.number().int().min(20).max(200).optional(),
        refresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        if ((args.game ?? 'poe1') === 'poe2') {
          throw new UpstreamToolError({
            code: 'UNSUPPORTED_BY_GAME',
            message: '物品估价 MCP (poe_appraisal) 当前仅支持 PoE1，PoE2 估价后续追加。',
            retryable: false
          });
        }
        const job = runtime.startAppraisalJob(args);
        return okResult('started', {
          jobId: job.jobId,
          status: job.status,
          selection: job.selection,
          elapsedMs: 0
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_poll_appraisal',
    {
      title: 'App poll async appraisal job',
      description: 'Poll an in-flight appraisal job started by app_start_appraisal.',
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.appraisalJobs.get(args.jobId);
      if (!job) {
        return errResult(new Error(`Appraisal job not found: ${args.jobId}`));
      }
      const elapsedMs = (job.finishedAtMs ?? Date.now()) - job.startedAtMs;
      return okResult(job.status, {
        jobId: job.jobId,
        status: job.status,
        selection: job.selection,
        elapsedMs,
        result: job.result ?? null,
        annotation: job.annotation ?? null,
        error: job.error ?? null
      });
    }
  );

  registrar.registerTool(
    'app_start_refresh',
    {
      title: 'App start async snapshot refresh',
      description:
        'Start an asynchronous character/stash snapshot fetch so 40-90s PoE1 captures never hit host RPC timeouts (40001). Poll with app_poll_refresh.',
      inputSchema: {
        game: gameEnum,
        noStash: z.boolean().optional(),
        goalId: z.string().optional(),
        accountName: z
          .string()
          .optional()
          .describe('PoE1：抓取前把流水线账号切到这个账号（cookie 必须是该账号的，否则 401）'),
        characterName: z
          .string()
          .optional()
          .describe('PoE1：抓这个角色的快照（并把流水线目标角色切到它）；不传则用配置里的角色')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = runtime.startRefreshJob(args);
        return okResult('started', {
          jobId: job.jobId,
          game: job.game,
          status: job.status,
          elapsedMs: 0
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_poll_refresh',
    {
      title: 'App poll async snapshot refresh',
      description: 'Poll an in-flight snapshot refresh job started by app_start_refresh.',
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.refreshJobs.get(args.jobId);
      if (!job) {
        return errResult(new Error(`Refresh job not found: ${args.jobId}`));
      }
      const elapsedMs = (job.finishedAtMs ?? Date.now()) - job.startedAtMs;
      return okResult(job.status, {
        jobId: job.jobId,
        game: job.game,
        status: job.status,
        elapsedMs,
        dashboard: job.dashboard ?? null,
        error: job.error ?? null
      });
    }
  );

  registrar.registerTool(
    'app_add_poe2_character',
    {
      title: 'App add a PoE2 character from a WeGame share link',
      description:
        'App-only: register another PoE2 character channel from a WeGame companion share link (or bare share_code) and fetch ' +
        'its first snapshot. character-mcp persists it under <poe2.root>/data/share_codes/roles.json so characters_list ' +
        'game=poe2 lists it; the share code is never echoed in full.',
      inputSchema: {
        shareLink: z
          .string()
          .min(16)
          .describe("WeGame share link ('.../#/share/<code>' or '...?share_code=<code>') or the bare share_code"),
        characterName: z
          .string()
          .optional()
          .describe('Optional override; normally omitted because the API returns the role name'),
        fetch: z.boolean().optional().describe('Fetch the first snapshot immediately (default true)'),
        accountName: z.string().optional().describe('Optional account label for display'),
        league: z.string().optional().describe('Optional league label')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const data = await runtime.upstream.addPoe2Character({
          shareLink: String(args.shareLink),
          ...(typeof args.characterName === 'string' && args.characterName.trim()
            ? { characterName: args.characterName.trim() }
            : {}),
          fetch: args.fetch !== false,
          accountName: typeof args.accountName === 'string' ? args.accountName : undefined,
          league: typeof args.league === 'string' ? args.league : undefined
        });
        return okResult(data.fetched ? 'fetched' : 'registered', data);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_remove_poe2_character',
    {
      title: 'App remove a runtime-added PoE2 character',
      description:
        'App-only: remove a character from the PoE2 runtime role registry (data/share_codes/roles.json). Roles defined in ' +
        'config.poe2.shareCodes or the primary share code are untouched; snapshots stay on disk.',
      inputSchema: {
        characterName: z.string().min(1).describe('Character channel name to remove')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const data = await runtime.upstream.removePoe2Character(String(args.characterName));
        return okResult('ok', data);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_load_stash_layout',
    {
      title: 'App load 1:1 stash/bag/equipment layout',
      description: 'Zero-token 1:1 stash tab + bag + equipment layout with 4-state evaluation annotations.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        tab: z.union([z.string(), z.number()]).optional(),
        includeEmpty: z.boolean().optional(),
        allTabs: z.boolean().optional().describe('同时返回所有仓库页的物品（用于跨页列表与跳转）'),
        scanMode: z
          .enum(['cached', 'current', 'all_pages'])
          .optional()
          .describe('PoE2 only: cached(默认读本地多页缓存,不抢鼠标) | current(实时读当前页+背包) | all_pages(自动翻页全量扫描)')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const layout = await runtime.loadStashLayout(args);
        return okResult('ok', layout as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_annotate_item',
    {
      title: 'App annotate item 4-state status',
      description: 'Zero-token 4-state item annotation update from the 1:1 layout UI.',
      inputSchema: {
        itemKey: z.string().min(1),
        game: z.enum(['poe1', 'poe2']),
        status: z.enum(['high_price', 'useful', 'useless', 'unevaluated']),
        reason: z.string().optional(),
        role: z.enum(['core', 'craft_base', 'upgrade_candidate', 'keep_material', 'sell_candidate', 'junk']).optional(),
        goalId: z.string().optional(),
        price: z.number().optional(),
        currency: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const now = new Date().toISOString();
        const saved = runtime.annotations.upsert({
          itemKey: args.itemKey,
          game: args.game,
          status: args.status,
          build:
            args.reason !== undefined || args.role !== undefined
              ? {
                  role: args.role,
                  goalId: args.goalId,
                  reason: args.reason ?? '',
                  updatedAt: now
                }
              : undefined,
          market:
            args.price !== undefined
              ? {
                  price: args.price,
                  currency: args.currency ?? 'divine',
                  appraisedAt: now,
                  source: 'manual'
                }
              : undefined
        });
        return okResult('ok', { annotation: saved });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'pob_scan_tree',
    {
      title: 'Scan nearby passive tree nodes & low-value stubs via PoB (official zh-rCN)',
      description:
        'Run PoB native passive-node power scan around the current allocated path (1-6 pts), returning top nearby Notables/Keystones/Masteries/Jewel Sockets and safe removable dead-end stubs with official Simplified Chinese names (PoeCharm zh-rCN) and exact ΔDPS/ΔEHP/ΔPhysMaxHit/ΔLife.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        maxDist: z.number().int().min(1).max(6).default(4),
        sortBy: z.enum(['balanced', 'dps', 'ehp', 'survival', 'physMaxHit', 'life']).default('survival'),
        topK: z.number().int().min(3).max(25).default(10),
        includeSmall: z.boolean().default(false)
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const supp =
          (await runtime.upstream.getCharacterSupplement(game, snap.character.name, snap.snapshotId)) ??
          runtime.pobSupplements.get(game, snap.character.name);
        const scan = await runtime.upstream.scanPobTree({
          game,
          xmlPath,
          configInputs: supp?.configInputs,
          customMods: supp?.customMods,
          maxDist: args.maxDist,
          sortBy: args.sortBy as PobTreeScanSortBy,
          topK: args.topK,
          includeSmall: args.includeSmall
        });
        const xmlSig = extractXmlTreeSignature(xmlPath) ?? scan.treeMeta.treeSignature;
        const isAdHocXml = Boolean(args.xmlPath && !args.snapshot);
        const cachedEntry = isAdHocXml
          ? null
          : runtime.treeScans.save({
              game,
              characterName: snap.character.name,
              snapshotId: snap.snapshotId,
              characterLevel: snap.character.level,
              treeSignature: xmlSig,
              sortBy: args.sortBy as PobTreeScanSortBy,
              maxDist: args.maxDist,
              triggerReason: 'manual',
              scan
            });
        const displayLabel = isAdHocXml
          ? path.basename(xmlPath, '.xml')
          : `${snap.character.name} Lv${snap.character.level}`;
        const lines: string[] = [
          `[PoB ${game.toUpperCase()} 天赋扫描 · ${displayLabel} · ${scan.calcMs}ms] 排序=${scan.sortBy} 步数≤${scan.maxDist} 译名=${scan.translationSource ?? 'en'}`
        ];
        if (scan.topAddNodes.length > 0) {
          lines.push('\n## 附近推荐加点（官方简中）');
          for (const [i, n] of scan.topAddNodes.slice(0, 8).entries()) {
            const pathStr = n.path.map((p) => p.nameCn).join(' → ');
            lines.push(
              `${i + 1}. 【${n.nameCn}】(${n.nameEn} | ${n.points}点 | ${pathStr})：ΔEHP ${n.delta.totalEhp >= 0 ? '+' : ''}${n.delta.totalEhp} (${n.delta.totalEhpPct != null ? `${n.delta.totalEhpPct >= 0 ? '+' : ''}${n.delta.totalEhpPct}%` : '0%'}) | ΔDPS ${n.delta.primaryDpsPct != null ? `${n.delta.primaryDpsPct >= 0 ? '+' : ''}${n.delta.primaryDpsPct}%` : '0%'} | Δ物承伤 ${n.delta.physMaxHit >= 0 ? '+' : ''}${n.delta.physMaxHit} | Δ血量 ${n.delta.life >= 0 ? '+' : ''}${n.delta.life}`
            );
          }
        }
        if (scan.lowValueAllocated.length > 0) {
          lines.push('\n## 可退低效 / 死胡同节点');
          for (const [i, r] of scan.lowValueAllocated.slice(0, 6).entries()) {
            const warn = [r.breaksAttrReq ? '⚠断属性' : null, r.breaksResCap ? '⚠掉抗上限' : null]
              .filter(Boolean)
              .join(' ');
            lines.push(
              `${i + 1}. ${r.isDeadEndStub ? '[死胡同]' : '[叶子点]'} ${r.nodes.map((x) => x.nameCn).join(' + ')} (可退 ${r.refundPoints} 点)${warn ? ` ${warn}` : ''}：ΔEHP ${r.delta.totalEhp} | ΔDPS ${r.delta.primaryDpsPct ?? 0}% | Δ血量 ${r.delta.life}`
            );
          }
        }
        if (scan.utilityMasteries.length > 0) {
          lines.push('\n## 附近机制专精');
          for (const m of scan.utilityMasteries.slice(0, 4)) {
            lines.push(`- ${m.nameCn} (${m.points}点)：${(m.statsCn[0] ?? m.statsEn[0] ?? '').replace(/\n/g, ' / ')}`);
          }
        }
        if (scan.nearbySockets.length > 0) {
          lines.push('\n## 附近未点珠宝槽');
          for (const s of scan.nearbySockets.slice(0, 4)) {
            lines.push(`- ${s.nameCn} (${s.points}点)：${s.path.map((p) => p.nameCn).join(' → ')}`);
          }
        }
        return okResult(lines.join('\n'), cachedEntry as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_diff_item',
    {
      title: 'App PoB item diff',
      description: 'Zero-token PoB item hot-swap simulation from UI.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        slotName: z.string().optional(),
        itemText: z.string().min(5)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.diffPobItem({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          slotName: args.slotName,
          itemText: args.itemText
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_simulate_mod',
    {
      title: 'App PoB mod simulation',
      description: 'Zero-token PoB mod addition/replacement simulation from UI.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        slotName: z.string().min(1),
        addMods: z.array(z.string()).optional(),
        replaceMods: z.array(z.object({ match: z.string(), with: z.string() })).optional(),
        quality: z.number().int().min(0).max(30).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.simulatePobMod({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          slotName: args.slotName,
          addMods: args.addMods,
          replaceMods: args.replaceMods,
          quality: args.quality
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_start_pob_export',
    {
      title: 'App start async PoB XML export for current snapshot',
      description: 'Export current PoE1 snapshot via poe-character-mcp pob_export asynchronously and compute PoB metrics.',
      inputSchema: {
        game: gameEnum,
        snapshotId: z.string().min(1),
        goalId: z.string().optional(),
        mainSkill: z.string().optional().describe('Build-intent main skill override (CN/EN); defaults to the active goal mainSkill')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = runtime.startPobExportJob(args);
        return okResult('started', { jobId: job.jobId, status: job.status, elapsedMs: 0 });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_poll_pob_export',
    {
      title: 'App poll async PoB XML export job',
      description: 'Poll an in-flight pob_export job started by app_start_pob_export.',
      inputSchema: { jobId: z.string().min(1) },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.pobExportJobs.get(args.jobId);
      if (!job) return errResult(new Error(`PoB export job not found: ${args.jobId}`));
      return okResult(job.status, {
        jobId: job.jobId,
        status: job.status,
        elapsedMs: (job.finishedAtMs ?? Date.now()) - job.startedAtMs,
        xmlPath: job.xmlPath ?? null,
        translatedPct: job.translatedPct ?? null,
        dashboard: job.dashboard ?? null,
        error: job.error ?? null
      });
    }
  );

  registrar.registerTool(
    'app_save_pob_supplement',
    {
      title: 'App save local PoB combat supplements and recalculate',
      description: 'Save per-character local combat assumptions (spectres/AG/customMods/configInputs) and return updated dashboard.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']),
        characterName: z.string().min(1),
        snapshotId: z.string().optional(),
        goalId: z.string().optional(),
        customMods: z.array(z.string()).optional(),
        configInputs: z.record(z.union([z.boolean(), z.number(), z.string()])).optional(),
        entities: z
          .object({
            spectres: z
              .array(z.union([z.string(), z.object({ id: z.string(), name: z.string().nullable().optional() })]))
              .optional(),
            animateGuardian: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.string(),
                    name: z.string().nullable().optional(),
                    itemText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            graftOrMerc: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.enum(['Head', 'Torso', 'Upper Limb', 'Lower Limb']),
                    name: z.string(),
                    ilvl: z.number().nullable().optional(),
                    modSummary: z.string().nullable().optional(),
                    rawText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            pantheon: z.string().optional(),
            weaponSetNotes: z.string().optional(),
            spiritNotes: z.string().optional()
          })
          .optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const syncRes = await runtime.upstream.saveCharacterSupplement({
          game: args.game,
          characterName: args.characterName,
          snapshot: args.snapshotId,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const saved = runtime.pobSupplements.upsert({
          game: args.game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const dashboard = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshotId,
          includeUpstreamHealth: true
        });
        return okResult('ok', {
          supplement: saved,
          syncedUpstream: syncRes.ok,
          upstreamFile: syncRes.file,
          upstreamError: syncRes.error,
          dashboard
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_scan_tree',
    {
      title: 'App PoB passive tree optimization scan',
      description: 'Zero-token PoB passive tree node-power scan from UI with official zh-rCN translations.',
      inputSchema: {
        game: gameEnum,
        snapshotId: z.string().optional(),
        xmlPath: z.string().optional(),
        maxDist: z.number().int().min(1).max(6).optional(),
        sortBy: z.enum(['balanced', 'dps', 'ehp', 'survival', 'physMaxHit', 'life']).optional(),
        topK: z.number().int().min(3).max(25).optional(),
        includeSmall: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshotId);
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先点「生成当前快照 PoB 实算」`);
          }
          xmlPath = resolved;
        }
        const supp =
          (await runtime.upstream.getCharacterSupplement(game, snap.character.name, snap.snapshotId)) ??
          runtime.pobSupplements.get(game, snap.character.name);
        const maxDist = args.maxDist ?? 4;
        const sortBy = (args.sortBy ?? 'survival') as PobTreeScanSortBy;
        const scan = await runtime.upstream.scanPobTree({
          game,
          xmlPath,
          configInputs: supp?.configInputs,
          customMods: supp?.customMods,
          maxDist,
          sortBy,
          topK: args.topK ?? 10,
          includeSmall: Boolean(args.includeSmall)
        });
        const xmlSig = extractXmlTreeSignature(xmlPath) ?? scan.treeMeta.treeSignature;
        const entry = runtime.treeScans.save({
          game,
          characterName: snap.character.name,
          snapshotId: snap.snapshotId,
          characterLevel: snap.character.level,
          treeSignature: xmlSig,
          sortBy,
          maxDist,
          triggerReason: 'manual',
          scan
        });
        return okResult('ok', entry as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_get_pob_catalog',
    {
      title: 'App get verified PoB catalog & presets (game-aware)',
      description: 'Zero-token lookup of PoB verified Spectre IDs (PoE1), AG unique presets (PoE1), and game-specific quick-mod / combat simulation templates.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        query: z.string().optional(),
        limit: z.number().int().min(10).max(200).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const catalog = getPobCatalog(args.query, args.limit ?? 60, args.game ?? 'poe1');
        return okResult('ok', catalog as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // ---- Phase 3: Meta Benchmark (poe-ninja-mcp 5th upstream) ----
  const tierEnum = z.enum(['leveling', 'early', 'mid', 'late', 'endgame', 'ag', 'other']);

  registrar.registerTool(
    'meta_overview',
    {
      title: 'Fetch poe.ninja public meta overview',
      description:
        'Query poe-ninja-mcp for live PoE1/PoE2 SC/HC/SSF ascendancy and main-skill popularity & trends from poe.ninja public JSON endpoints.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        ascendancy: z.string().optional(),
        includeHardcoreAndSsf: z.boolean().optional(),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const overviews = await runtime.upstream.getNinjaMetaOverview({
          game,
          league: args.league,
          ascendancy: args.ascendancy,
          includeHardcoreAndSsf: args.includeHardcoreAndSsf ?? true,
          forceRefresh: args.forceRefresh
        });
        const text = overviews
          .map(
            (o) =>
              `[${o.leagueName} · ${o.totalBuilds}人] ${o.statistics
                .slice(0, 5)
                .map((s) => `${s.ascendancy}${s.skill ? `/${s.skill}` : ''} ${s.percentage}%`)
                .join(' | ')}`
          )
          .join('\n');
        return okResult(text || '未找到对应大盘数据', { game, overviews });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'benchmark_import',
    {
      title: 'Import reference PoB benchmark build',
      description:
        'Import an authoritative reference build into poe-ninja-mcp from a local multi-stage PoB XML (e.g. sleepycat.xml), a pobb.in URL, a raw PoB export code, or browser-exported JSON.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        pobbInUrl: z.string().optional(),
        pobCode: z.string().optional(),
        browserBundleJson: z.string().optional(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        notes: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const imported = await runtime.upstream.importBenchmark({
          game,
          xmlPath: args.xmlPath,
          pobbInUrl: args.pobbInUrl,
          pobCode: args.pobCode,
          browserBundleJson: args.browserBundleJson,
          title: args.title,
          tags: args.tags,
          notes: args.notes
        });
        const first = imported[0];
        return okResult(
          first
            ? `已导入 ${imported.length} 份参考标杆：${first.title}（${first.ascendancyName} · ${first.mainSkillName ?? '?'}，${first.stages.length} 阶段）`
            : '未导入任何标杆',
          { imported }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'benchmark_diff',
    {
      title: '4-dimension structured diff against reference benchmark',
      description:
        'Compare the active character PoB XML against a saved reference benchmark (gear slots, 6L skills & auras, passive tree with official CN names, spectres).',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        playerXmlPath: z.string().optional(),
        benchmarkId: z.string().min(1),
        itemSetId: z.string().optional(),
        skillSetId: z.string().optional(),
        treeSpecIndex: z.number().int().min(1).optional(),
        tier: tierEnum.optional(),
        excludeMageblood: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.playerXmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先运行 sync_pob_calc`);
          }
          xmlPath = resolved;
        }
        const diff = await runtime.upstream.diffBenchmark({
          game,
          playerXmlPath: xmlPath,
          benchmarkId: args.benchmarkId,
          itemSetId: args.itemSetId,
          skillSetId: args.skillSetId,
          treeSpecIndex: args.treeSpecIndex,
          tier: args.tier,
          excludeMageblood: args.excludeMageblood
        });
        return okResult(
          [`[四维对标] ${diff.player.ascendancyName} Lv${diff.player.level} vs ${diff.benchmark.title} (${diff.benchmark.itemSetTitle})`, ...diff.highlights.map((h) => `• ${h}`)].join('\n'),
          { diff }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_meta_overview',
    {
      title: 'App fetch poe.ninja public meta overview',
      description: 'Zero-token UI lookup of poe.ninja SC/HC/SSF meta overviews.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        ascendancy: z.string().optional(),
        forceRefresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const overviews = await runtime.upstream.getNinjaMetaOverview({
          game: args.game ?? 'poe1',
          league: args.league,
          ascendancy: args.ascendancy,
          includeHardcoreAndSsf: true,
          forceRefresh: args.forceRefresh
        });
        return okResult('ok', { overviews });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_benchmark_list',
    {
      title: 'App list reference benchmarks',
      description: 'Zero-token UI list of imported reference benchmarks.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const benchmarks = await runtime.upstream.listBenchmarks(args.game);
        return okResult('ok', { benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_benchmark_import',
    {
      title: 'App import reference benchmark',
      description: 'Zero-token UI import of a reference benchmark from xmlPath / pobbInUrl / pobCode.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        pobbInUrl: z.string().optional(),
        pobCode: z.string().optional(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const imported = await runtime.upstream.importBenchmark({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          pobbInUrl: args.pobbInUrl,
          pobCode: args.pobCode,
          title: args.title,
          tags: args.tags
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game ?? 'poe1');
        return okResult('ok', { imported, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_benchmark_diff',
    {
      title: 'App run 4-dimension benchmark diff',
      description: 'Zero-token UI 4-dimension diff between current snapshot PoB XML and a reference benchmark stage.',
      inputSchema: {
        game: gameEnum,
        playerXmlPath: z.string().optional(),
        snapshotId: z.string().optional(),
        benchmarkId: z.string().min(1),
        itemSetId: z.string().optional(),
        tier: tierEnum.optional(),
        excludeMageblood: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.playerXmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshotId);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先在「缺口诊断」点生成 PoB 实算`);
          }
          xmlPath = resolved;
        }
        const diff = await runtime.upstream.diffBenchmark({
          game,
          playerXmlPath: xmlPath,
          benchmarkId: args.benchmarkId,
          itemSetId: args.itemSetId,
          tier: args.tier,
          excludeMageblood: args.excludeMageblood
        });
        return okResult('ok', { diff });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'benchmark_discover',
    {
      title: 'Discover live top-creator builds & pobb.in links online',
      description:
        'Search online community guides (poebuilds.cc + live pobb.in /raw) for the current ascendancy & skill, optionally auto-importing Top N builds directly into the benchmark library.',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional(),
        skillQuery: z.string().optional().describe('Supports inline !negation, e.g. "Spark !Mageblood"'),
        exclude: z.array(z.string()).optional().describe('Terms to exclude, e.g. ["Mageblood","Headhunter"]'),
        preset: z.enum(['sleeper', 'league_start', 'boss_killer', 'hc_tank']).optional(),
        onlyWithPobbIn: z.boolean().optional(),
        limit: z.number().int().min(1).max(30).optional(),
        autoImportTop: z.number().int().min(0).max(5).optional(),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.discoverBenchmarks({
          game: args.game ?? 'poe1',
          ascendancy: args.ascendancy,
          skillQuery: args.skillQuery,
          exclude: args.exclude,
          preset: args.preset,
          onlyWithPobbIn: args.onlyWithPobbIn ?? true,
          limit: args.limit ?? 12,
          autoImportTop: args.autoImportTop ?? 0,
          forceRefresh: args.forceRefresh
        });
        const lines = res.guides
          .slice(0, 8)
          .map(
            (g, i) =>
              `${i + 1}. [${g.version ?? '?'}] ${g.author ?? '?'} (${g.popularity ?? '?'}) — ${g.title} ${g.pobbInUrl ? `| ${g.pobbInUrl}` : ''}`
          );
        return okResult(
          [`在线发现 ${res.guides.length} 条大佬 BD${res.imported.length ? `，已自动拉取入库 ${res.imported.length} 份` : ''}`, ...lines].join('\n'),
          res as unknown as Record<string, unknown>
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'benchmark_refresh',
    {
      title: 'Check and refresh online pobb.in benchmarks',
      description:
        'Re-fetch live /raw payloads for saved pobb.in benchmarks, compare contentHash, and update local cached builds automatically when authors publish updates.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        benchmarkId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.refreshBenchmarks({
          game: args.game,
          benchmarkId: args.benchmarkId
        });
        return okResult(
          `在线刷新完成（检查 ${res.checked} 份 pobb.in）：有更新 ${res.updated.length} / 已是最新 ${res.unchanged.length} / 失败 ${res.failed.length}`,
          res as unknown as Record<string, unknown>
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_benchmark_discover',
    {
      title: 'App discover live community builds & pobb.in links',
      description: 'Zero-token UI live discovery of top creator pobb.in builds.',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional(),
        skillQuery: z.string().optional(),
        exclude: z.array(z.string()).optional(),
        preset: z.enum(['sleeper', 'league_start', 'boss_killer', 'hc_tank']).optional(),
        autoImportTop: z.number().int().min(0).max(5).optional(),
        forceRefresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.discoverBenchmarks({
          game: args.game ?? 'poe1',
          ascendancy: args.ascendancy,
          skillQuery: args.skillQuery,
          exclude: args.exclude,
          preset: args.preset,
          onlyWithPobbIn: true,
          limit: 12,
          autoImportTop: args.autoImportTop ?? 0,
          forceRefresh: args.forceRefresh
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game ?? 'poe1');
        return okResult('ok', { ...res, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_benchmark_refresh',
    {
      title: 'App refresh online pobb.in benchmarks',
      description: 'Zero-token UI check & sync for online pobb.in benchmark updates.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        benchmarkId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.refreshBenchmarks({
          game: args.game,
          benchmarkId: args.benchmarkId
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game);
        return okResult('ok', { ...res, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 26. Liquid wealth & personal market stall (C-13 / C-14) + pinned benchmark decision
  registrar.registerTool(
    'get_wealth',
    {
      title: 'Get liquid currency wealth (PoE1 stash) / season currency (PoE2)',
      description:
        'PoE1: exact tradable unbound Divine/Chaos/currency counts separated from lockedToAccount bound currency from the ' +
        'newest stash-bearing local snapshot (zero network calls). PoE2: no public stash/bag API exists, so this returns the ' +
        'per-role season currency totals (divine/exalted orbs) the WeGame helper shows — the closest thing to liquid wealth.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional().describe('Optional snapshot ID; defaults to latest with stash fallback')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (game === 'poe2') {
          const res = await runtime.upstream.getPoe2Wealth({ snapshot: args.snapshot });
          const w = (res.wealth ?? null) as
            | { divine?: number | null; exalted?: number | null; yesterdayDivine?: number | null; yesterdayExalted?: number | null }
            | null;
          if (!w) {
            return okResult('该 PoE2 快照没有赛季通货数据（旧快照或接口未返回）；可加 live=true 重查', { game, wealth: null });
          }
          const bits = [
            `神圣石 ${w.divine ?? '?'}D`,
            `崇高石 ${w.exalted ?? '?'}`,
            w.yesterdayDivine || w.yesterdayExalted
              ? `昨日 ${w.yesterdayDivine ?? 0}D / ${w.yesterdayExalted ?? 0}`
              : '昨日无变化'
          ];
          const text =
            `PoE2 赛季通货（快照 ${res.snapshotId ?? args.snapshot ?? 'latest'}）：\n` +
            `- ${bits.join(' | ')}\n` +
            `- 说明：PoE2 无仓库/背包公开 API，这是 WeGame 助手展示的赛季累计值，不是可交易身家的精确口径。`;
          return okResult(text, { game, ...res });
        }
        const wealth = await runtime.upstream.getWealthSummary(game, args.snapshot);
        if (!wealth) {
          return okResult('当前游戏或快照暂不支持自动身家统计（目前仅 PoE1 仓库快照支持）。', { wealth: null });
        }
        const u = wealth.liquidUnbound;
        const b = wealth.accountBound;
        const summary = [
          `流动身家（非绑定可交易 · 快照 ${wealth.snapshotId}${wealth.fallbackUsed ? ' 自动回退含仓快照' : ''}）：`,
          `- 神圣石 ${u.divine}D | 混沌石 ${u.chaos}C | 崇高 ${u.exalted} | 剥离 ${u.annul} | 棱光催化剂 ${u.prismaticCatalyst} | GCP ${u.gcp}`,
          b.divine || b.chaos ? `- 账号绑定不可交易：神圣石 ${b.divine}D | 混沌石 ${b.chaos}C` : '- 无账号绑定神圣/混沌石',
          `- 仓库待售标价物品数：${wealth.pricedStashCount} 件`
        ].join('\n');
        return okResult(summary, { wealth });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'get_poe2_key_data',
    {
      title: 'PoE2 official key stats (life/mana/evasion/resists/spirit/DPS)',
      description:
        'The WeGame helper "关键数据" card for the current PoE2 role: life, mana, evasion value/rate, four resistances, ' +
        'spirit, rarity, movement speed, attributes and per-skill DPS. These are the official panel numbers and may differ ' +
        'from local PoB math (different capture moment / unbuffed panel values).',
      inputSchema: {
        snapshot: z.string().optional().describe('Optional snapshot ID; defaults to latest with a key-data fallback')
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.getPoe2KeyData({ snapshot: args.snapshot });
        const kd = (res.keyData ?? null) as
          | {
              life?: number | null;
              mana?: number | null;
              spirit?: number | null;
              rarity?: number | null;
              movementVelocity?: number | null;
              evasion?: number | null;
              evasionRate?: number | null;
              resistances?: { fire?: number | null; cold?: number | null; lightning?: number | null; chaos?: number | null };
              attributes?: { strength?: number | null; dexterity?: number | null; intelligence?: number | null };
              skills?: Array<{ name?: string | null; totalDps?: number | null }>;
            }
          | null;
        if (!kd) {
          return okResult('该 PoE2 快照没有官方面板数据（旧快照）；可先抓一次新快照。', { game: 'poe2', keyData: null });
        }
        const r = kd.resistances ?? {};
        const a = kd.attributes ?? {};
        const skills = (kd.skills ?? [])
          .map((s) => `${s.name ?? '?'} ${s.totalDps != null ? Math.round(s.totalDps) : '?'}`)
          .join(' / ');
        const text =
          `PoE2 官方面板数值（快照 ${res.snapshotId ?? args.snapshot ?? 'latest'}，来自 WeGame 助手）：\n` +
          `- 生命 ${kd.life ?? '?'} | 法力 ${kd.mana ?? '?'} | 闪避 ${kd.evasion ?? '?'}${kd.evasionRate != null ? `（${kd.evasionRate}%）` : ''} | 精魂 ${kd.spirit ?? '?'}\n` +
          `- 四抗 火 ${r.fire ?? '?'}% / 冰 ${r.cold ?? '?'}% / 雷 ${r.lightning ?? '?'}% / 混 ${r.chaos ?? '?'}%\n` +
          `- 力量 ${a.strength ?? '?'} / 敏捷 ${a.dexterity ?? '?'} / 智力 ${a.intelligence ?? '?'} | 稀有度 ${kd.rarity ?? '?'}% | 移速 ${kd.movementVelocity ?? '?'}%\n` +
          `- 技能面板 DPS：${skills || '无'}\n` +
          `- 注意：这是官方面板数值，可能和本地 PoB 实算（含增益/不同时间点）不一致。`;
        return okResult(text, { game: 'poe2', ...res });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'my_market',
    {
      title: 'Inspect personal market stall listings & completed sales',
      description:
        'Query your active Tencent CN PoE market stall listings, stagnant items (>48h), recent completed sales, ' +
        'and sales occurring after your latest stash snapshot (possibly unclaimed revenue). Disk-cached with freshness.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        accountName: z.string().optional().describe('Defaults to active character accountName (e.g. 布萊恩#5012)'),
        mode: z.enum(['both', 'listings', 'history']).optional(),
        limit: z.number().int().min(1).max(40).optional(),
        stagnantHours: z.number().int().min(1).max(720).optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const ctx = runtime.activeContextByGame[game];
        const snap = ctx ? null : await runtime.upstream.getCharacterSnapshot(game);
        const wealth = await runtime.upstream.getWealthSummary(game, ctx?.snapshotId ?? snap?.snapshotId);
        const accountName = args.accountName ?? ctx?.accountName ?? snap?.accountName ?? undefined;
        const league = args.league ?? ctx?.league ?? snap?.character.league ?? undefined;
        const payload = await runtime.upstream.getMyMarket({
          game,
          league,
          accountName,
          mode: args.mode ?? 'both',
          limit: args.limit ?? 20,
          stagnantHours: args.stagnantHours ?? 48,
          sinceTimestamp: wealth?.generatedAt ?? snap?.generatedAt ?? null,
          cacheMode: args.cacheMode,
          maxAgeSec: args.maxAgeSec
        });
        const fmtTotals = (arr?: Array<{ currencyText: string | null; currency: string; total: number; count: number }>) =>
          (arr ?? []).map((t) => `${t.total} ${t.currencyText ?? t.currency} (${t.count}笔)`).join(' / ') || '无';
        const lines = [
          `个人市集 [${payload.league ?? '?'}]（账号 ${payload.accountName ?? '当前登录'} · ${payload.freshness?.source === 'cache' ? `缓存 ${Math.max(1, Math.round((payload.freshness.ageSec || 0) / 60))}分钟前` : '实时'}）：`,
          payload.listings
            ? `- 活跃摊位：共 ${payload.listings.total} 件（展示前 ${payload.listings.returned} 件；滞销≥${payload.listings.stagnantHours}h：${payload.listings.stagnantCount} 件；标价合计：${fmtTotals(payload.listings.listingsByCurrency)}）`
            : null,
          payload.history
            ? `- 成交记录（官方近 ${payload.history.totalRecorded} 笔）：近24h ${fmtTotals(payload.history.last24hByCurrency)} | 近7天 ${fmtTotals(payload.history.last7dByCurrency)}`
            : null,
          payload.history?.salesSinceSnapshotCount
            ? `- ⚠ 最近仓库快照之后新增成交 ${payload.history.salesSinceSnapshotCount} 笔（可能尚未取回入库）：${fmtTotals(payload.history.possiblyUnclaimedByCurrency)}`
            : null
        ].filter(Boolean);
        return okResult(lines.join('\n'), payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_my_market',
    {
      title: 'App inspect personal market stall & sales history',
      description: 'Zero-token UI lookup for active stall listings and recent completed sales.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        accountName: z.string().optional(),
        mode: z.enum(['both', 'listings', 'history']).optional(),
        limit: z.number().int().min(1).max(40).optional(),
        stagnantHours: z.number().int().min(1).max(720).optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const ctx = runtime.activeContextByGame[game];
        const wealth = await runtime.upstream.getWealthSummary(game, ctx?.snapshotId);
        const payload = await runtime.upstream.getMyMarket({
          game,
          league: args.league ?? ctx?.league ?? undefined,
          accountName: args.accountName ?? ctx?.accountName ?? undefined,
          mode: args.mode ?? 'both',
          limit: args.limit ?? 20,
          stagnantHours: args.stagnantHours ?? 48,
          sinceTimestamp: wealth?.generatedAt ?? null,
          cacheMode: args.cacheMode ?? 'prefer_cache',
          maxAgeSec: args.maxAgeSec ?? 900
        });
        return okResult('ok', { myMarket: payload });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pin_benchmark',
    {
      title: 'App pin or unpin primary benchmark route',
      description: 'Zero-token UI persistence for pinning the chosen primary reference benchmark for the active character.',
      inputSchema: {
        action: z.enum(['pin', 'unpin']),
        game: gameEnum,
        characterName: z.string().optional(),
        benchmarkId: z.string().optional(),
        benchmarkTitle: z.string().optional(),
        itemSetId: z.string().optional(),
        itemSetTitle: z.string().optional(),
        tier: tierEnum.optional(),
        league: z.string().optional().describe('Reference league/season (null when unknown)'),
        mainSkillName: z.string().optional().describe('Reference main skill, to check it matches the goal'),
        reason: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const charName = args.characterName ?? runtime.activeContextByGame[game]?.characterName;
        if (!charName) throw new Error('缺少 characterName，无法绑定主参考路线');
        if (args.action === 'unpin') {
          runtime.pinnedBenchmarks.unpin(game, charName);
          return okResult('ok', { pinnedBenchmark: null });
        }
        if (!args.benchmarkId || !args.benchmarkTitle) {
          throw new Error('pin 需要 benchmarkId 与 benchmarkTitle');
        }
        const pinned = runtime.pinnedBenchmarks.pin({
          game,
          characterName: charName,
          benchmarkId: args.benchmarkId,
          benchmarkTitle: args.benchmarkTitle,
          itemSetId: args.itemSetId ?? null,
          itemSetTitle: args.itemSetTitle ?? null,
          tier: args.tier ?? null,
          league: args.league ?? null,
          mainSkillName: args.mainSkillName ?? null,
          reason: args.reason ?? null
        });
        return okResult('ok', { pinnedBenchmark: pinned });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // Cross-harness UI state (panel selection / preferences). Kept out of the
  // agent-facing table: only the panel transports read or write it.
  registrar.registerTool(
    'app_ui_state_get',
    {
      title: 'Read shared UI state',
      description:
        'Read the UI state both harnesses share (active panel, sub-view, display preferences).',
      inputSchema: {},
      _meta: APP_ONLY_META
    },
    async () => {
      try {
        const state = runtime.uiState.read();
        return okResult(JSON.stringify(state.ui ?? {}), { ...state });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_ui_state_put',
    {
      title: 'Write shared UI state',
      description:
        'Merge a partial UI state into the file both harnesses read, so the other one resumes where this one stopped.',
      inputSchema: {
        patch: z
          .record(z.unknown())
          .describe('JSON object of UI keys to merge; a key set to null removes nothing, omit keys to leave them'),
        source: z.string().optional().describe('Which harness wrote this: antigravity | dsh')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const next = runtime.uiState.patch(
          (args.patch ?? {}) as Record<string, unknown>,
          args.source ?? 'antigravity'
        );
        return okResult('ok', { ...next });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // Fast (<1ms) shared-data mtime stamp so Antigravity & DSH panels stay synced
  // automatically whenever chat tools mutate todos / annotations / pinned / dossiers.
  registrar.registerTool(
    'app_state_stamp',
    {
      title: 'Read shared data directory modification stamp',
      description: 'Zero-token mtime fingerprint for automatic panel sync.',
      inputSchema: {},
      _meta: APP_ONLY_META
    },
    async () => {
      try {
        const stamp = runtime.getSharedStamp();
        return okResult(JSON.stringify(stamp), stamp as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'manage_dossier',
    {
      title: 'Manage per-character strategic direction & structured proposal ledger',
      description:
        'Persist the active character build direction, stage notes, and structured proposal evaluations ' +
        '(problem, proposal, PoB benefit, Trade cost, verdict [adopted/rejected/deferred/done/note], reason, revisitWhen) ' +
        'so every new conversation reuses past conclusions and NEVER repeats already-rejected or already-evaluated proposals.',
      inputSchema: {
        action: z.enum(['get', 'set_direction', 'add_decision', 'remove_decision']),
        game: gameEnum,
        characterName: z.string().optional().describe('Defaults to active character'),
        direction: z.string().optional().describe('Overall build direction summary'),
        stageNote: z.string().optional().describe('Current progression stage note'),
        id: z.string().optional().describe('Decision note id (for update/remove)'),
        topic: z.string().optional().describe('Short proposal / decision topic label'),
        summary: z.string().optional().describe('One-line summary (auto-synthesized if structured fields are given)'),
        verdict: z
          .enum(['adopted', 'rejected', 'deferred', 'done', 'note'])
          .optional()
          .describe('Conclusion status: adopted (采纳待做), rejected (否决禁重提), deferred (搁置待条件), done (已完成), note (一般备忘)'),
        problem: z.string().optional().describe('What gap/problem this proposal aimed to solve'),
        proposal: z.string().optional().describe('Concrete upgrade/craft/respec option evaluated'),
        benefit: z.string().optional().describe('Quantified PoB benefit (e.g. ΔDPS +14.2%, ΔEHP +18%)'),
        cost: z.string().optional().describe('Quantified Trade/currency cost with date (e.g. 15D成品 / 自制5-7D每次)'),
        reason: z.string().optional().describe('Why this verdict was reached'),
        revisitWhen: z.string().optional().describe('Concrete trigger to re-evaluate later (e.g. 价格跌破10D 或 流动身家>=25D)'),
        snapshotId: z.string().optional().describe('Snapshot ID when evaluated (defaults to active snapshot)')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const activeCtx = runtime.activeContextByGame[game];
        const charName =
          args.characterName?.trim() ||
          activeCtx?.characterName ||
          (await runtime.upstream.getCharacterSnapshot(game)).character.name;

        const fmtVerdict = (v?: string) => {
          switch (v) {
            case 'adopted':
              return '✅已采纳';
            case 'rejected':
              return '❌已否决';
            case 'deferred':
              return '⏸已搁置';
            case 'done':
              return '🏁已完成';
            default:
              return '📝备忘';
          }
        };

        const fmtDecision = (d: import('@poe-copilot/core').CharacterDecisionNote) => {
          const date = (d.updatedAt || d.createdAt || '').slice(0, 10);
          const parts = [
            d.problem ? `问题:${d.problem}` : null,
            d.proposal ? `方案:${d.proposal}` : null,
            d.benefit ? `收益:${d.benefit}` : null,
            d.cost ? `成本:${d.cost}` : null,
            d.reason ? `原因:${d.reason}` : null,
            d.revisitWhen ? `重评条件:${d.revisitWhen}` : null
          ].filter(Boolean);
          const body = parts.length > 0 ? parts.join(' ｜ ') : d.summary;
          return `- [${fmtVerdict(d.verdict)} · ${d.topic}${date ? ` · ${date}` : ''}] ${body} (\`${d.id}\`)`;
        };

        if (args.action === 'get') {
          const dossier = runtime.dossiers.get(game, charName);
          if (!dossier) {
            return okResult(`角色「${charName}」尚未记录全局方向与方案评估账本。`, { dossier: null });
          }
          const lines = [
            `# ${charName} 全局方向与方案评估账本`,
            dossier.direction ? `- 方向：${dossier.direction}` : null,
            dossier.stageNote ? `- 阶段：${dossier.stageNote}` : null,
            ...dossier.decisions.map(fmtDecision)
          ].filter(Boolean);
          return okResult(lines.join('\n'), { dossier });
        }

        if (args.action === 'set_direction') {
          const dossier = runtime.dossiers.setDirection(game, charName, {
            direction: args.direction,
            stageNote: args.stageNote
          });
          return okResult(`已更新「${charName}」的全局方向备忘。`, { dossier });
        }

        if (args.action === 'add_decision') {
          if (!args.topic) {
            throw new Error('add_decision 需要提供 topic（以及 summary 或 problem/proposal/reason）');
          }
          if (!args.summary && !args.proposal && !args.reason && !args.problem) {
            throw new Error('add_decision 至少需要提供 summary 或 structured 字段（problem/proposal/reason）');
          }
          const { dossier, note } = runtime.dossiers.upsertDecision(game, charName, {
            id: args.id,
            topic: args.topic,
            summary: args.summary,
            verdict: args.verdict,
            problem: args.problem,
            proposal: args.proposal,
            benefit: args.benefit,
            cost: args.cost,
            reason: args.reason,
            revisitWhen: args.revisitWhen,
            snapshotId: args.snapshotId ?? activeCtx?.snapshotId ?? null
          });
          return okResult(`已记录方案结论 ${fmtDecision(note)}`, { dossier, note });
        }

        // remove_decision
        const target = args.id || args.topic;
        if (!target) throw new Error('remove_decision 需要提供 id 或 topic');
        const dossier = runtime.dossiers.removeDecision(game, charName, target);
        return okResult(`已移除决策「${target}」。`, { dossier });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  const shoppingQuerySchema = z.object({
    game: gameEnum,
    name: z.string().optional(),
    type: z.string().optional(),
    term: z.string().optional(),
    category: z.string().optional(),
    rarity: z.enum(['normal', 'magic', 'rare', 'unique', 'nonunique', 'uniquefoil']).optional(),
    status: z.enum(['securable', 'any', 'online']).optional(),
    stats: z
      .array(
        z.object({
          id: z.string().optional(),
          text: z.string().optional(),
          min: z.number().optional(),
          max: z.number().optional(),
          value: z.number().optional()
        })
      )
      .optional(),
    price: z
      .object({
        min: z.number().optional(),
        max: z.number().optional(),
        currency: z.string().optional()
      })
      .optional(),
    ilvl: z
      .object({
        min: z.number().optional(),
        max: z.number().optional()
      })
      .optional(),
    corrupted: z.boolean().optional(),
    links: z.number().optional(),
    limit: z.number().int().min(1).max(20).optional()
  });

  const runShoppingScan = async (
    id: string,
    opts: { cacheMode?: 'prefer_cache' | 'live' | 'cache_only'; maxAgeSec?: number } = {}
  ) => {
    const item = runtime.shoppingList.get(id);
    if (!item) throw new Error(`未找到采购清单项：${id}`);
    const game: GameId = item.query.game ?? item.game ?? 'poe1';
    const effectiveLeague = runtime.activeContextByGame[game]?.league ?? undefined;
    const tradeResult = await runtime.upstream.searchTrade({
      ...item.query,
      game,
      league: effectiveLeague,
      cacheMode: opts.cacheMode ?? 'prefer_cache',
      maxAgeSec: opts.maxAgeSec
    });
    const summaryText =
      tradeResult.currencyStats.length > 0
        ? tradeResult.currencyStats
            .slice(0, 2)
            .map((c) => `${c.currency} 最低${c.min}/中位${c.median}`)
            .join('；')
        : tradeResult.total > 0
          ? `共 ${tradeResult.total} 条`
          : '暂无在售';
    const updatedItem =
      runtime.shoppingList.recordScan(id, {
        tradeUrl: tradeResult.tradeUrl ?? item.tradeUrl ?? null,
        lastQuote: {
          total: tradeResult.total,
          summaryText,
          fetchedAt: tradeResult.freshness?.fetchedAt ?? new Date().toISOString(),
          source: tradeResult.freshness?.source ?? 'live'
        }
      }) ?? item;
    return { item: updatedItem, tradeResult };
  };

  registrar.registerTool(
    'manage_shopping_list',
    {
      title: 'Manage persistent trade shopping list (filters + clickable URLs)',
      description:
        'Save, list, toggle, remove, or directly scan saved trade shopping-list items with exact structured filters ' +
        'and clickable poe.game.qq.com URLs so future checks run with zero LLM query regeneration.',
      inputSchema: {
        action: z.enum(['list', 'upsert', 'remove', 'toggle', 'scan']),
        game: gameEnum,
        characterName: z.string().optional(),
        id: z.string().optional(),
        title: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        status: z.enum(['watching', 'bought']).optional(),
        targetBudget: z.string().optional(),
        note: z.string().optional(),
        query: shoppingQuerySchema.optional(),
        tradeUrl: z.string().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const charName =
          args.characterName?.trim() || runtime.activeContextByGame[game]?.characterName || undefined;

        if (args.action === 'list') {
          const items = runtime.shoppingList.list(game, charName);
          const lines = items.map(
            (it) =>
              `- [${it.status === 'bought' ? '已买' : it.priority}] ${it.title} (${it.id})${it.targetBudget ? ` 预算:${it.targetBudget}` : ''}${it.lastQuote ? ` | 行情:${it.lastQuote.summaryText} (${it.lastQuote.total}件)` : ''}${it.tradeUrl ? ` | ${it.tradeUrl}` : ''}`
          );
          return okResult(lines.join('\n') || '采购清单为空。', { items });
        }

        if (args.action === 'upsert') {
          if (!args.title || !args.query) throw new Error('upsert 需要提供 title 和 query');
          const item = runtime.shoppingList.upsert({
            id: args.id,
            game,
            characterName: charName,
            title: args.title,
            priority: args.priority,
            status: args.status,
            targetBudget: args.targetBudget,
            note: args.note,
            query: args.query,
            tradeUrl: args.tradeUrl
          });
          return okResult(`已保存采购项「${item.title}」(${item.id})`, {
            item,
            items: runtime.shoppingList.list(game, charName)
          });
        }

        if (args.action === 'toggle') {
          if (!args.id) throw new Error('toggle 需要 id');
          const item = runtime.shoppingList.toggleStatus(args.id, args.status);
          if (!item) throw new Error(`未找到采购项：${args.id}`);
          return okResult(`已更新采购项「${item.title}」→ ${item.status}`, {
            item,
            items: runtime.shoppingList.list(game, charName)
          });
        }

        if (args.action === 'remove') {
          if (!args.id) throw new Error('remove 需要 id');
          const removed = runtime.shoppingList.remove(args.id);
          return okResult(removed ? `已移除采购项 ${args.id}` : `未找到采购项 ${args.id}`, {
            removed,
            items: runtime.shoppingList.list(game, charName)
          });
        }

        // scan
        if (!args.id) throw new Error('scan 需要 id');
        const { item, tradeResult } = await runShoppingScan(args.id, {
          cacheMode: args.cacheMode,
          maxAgeSec: args.maxAgeSec
        });
        return okResult(
          `采购项「${item.title}」扫盘完成：${item.lastQuote?.summaryText ?? '无'}（共 ${tradeResult.total} 件）${item.tradeUrl ? `\n直达链接：${item.tradeUrl}` : ''}`,
          { item, tradeResult, items: runtime.shoppingList.list(game, charName) }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_shopping_list',
    {
      title: 'App manage & one-click scan trade shopping list',
      description: 'Zero-token UI operations for saved trade shopping list items (list, upsert, toggle, remove, scan).',
      inputSchema: {
        action: z.enum(['list', 'upsert', 'remove', 'toggle', 'scan']),
        game: gameEnum,
        characterName: z.string().optional(),
        id: z.string().optional(),
        title: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        status: z.enum(['watching', 'bought']).optional(),
        targetBudget: z.string().optional(),
        note: z.string().optional(),
        query: shoppingQuerySchema.optional(),
        tradeUrl: z.string().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const charName =
          args.characterName?.trim() || runtime.activeContextByGame[game]?.characterName || undefined;

        if (args.action === 'list') {
          return okResult('ok', { items: runtime.shoppingList.list(game, charName) });
        }
        if (args.action === 'upsert') {
          if (!args.title || !args.query) throw new Error('upsert 需要 title 与 query');
          const item = runtime.shoppingList.upsert({
            id: args.id,
            game,
            characterName: charName,
            title: args.title,
            priority: args.priority,
            status: args.status,
            targetBudget: args.targetBudget,
            note: args.note,
            query: args.query,
            tradeUrl: args.tradeUrl
          });
          return okResult('ok', { item, items: runtime.shoppingList.list(game, charName) });
        }
        if (args.action === 'toggle') {
          if (!args.id) throw new Error('toggle 需要 id');
          const item = runtime.shoppingList.toggleStatus(args.id, args.status);
          return okResult('ok', { item, items: runtime.shoppingList.list(game, charName) });
        }
        if (args.action === 'remove') {
          if (!args.id) throw new Error('remove 需要 id');
          runtime.shoppingList.remove(args.id);
          return okResult('ok', { items: runtime.shoppingList.list(game, charName) });
        }
        if (!args.id) throw new Error('scan 需要 id');
        const { item, tradeResult } = await runShoppingScan(args.id, {
          cacheMode: args.cacheMode,
          maxAgeSec: args.maxAgeSec
        });
        return okResult('ok', {
          item,
          tradeResult,
          items: runtime.shoppingList.list(game, charName)
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // Shareable single-file HTML export (model-callable + UI app button)
  const buildAndWriteShareHtml = async (args: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    outPath?: string;
  }) => {
    const state = await runtime.buildDashboardState({
      game: args.game,
      goalId: args.goalId,
      snapshot: args.snapshot,
      includeUpstreamHealth: false
    });
    const html = renderShareableReportHtml(state);
    const safeChar = state.snapshot.character.name.replace(/[\\/:*?"<>|]+/g, '_');
    const fileName = `${safeChar}-${state.snapshot.snapshotId}-share.html`;
    const targetPath = args.outPath
      ? path.resolve(args.outPath)
      : path.join(runtime.cfg.dataDir, 'exports', fileName);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, html, 'utf8');
    return {
      path: targetPath,
      fileName,
      bytes: Buffer.byteLength(html, 'utf8'),
      game: state.game,
      characterName: state.snapshot.character.name,
      snapshotId: state.snapshot.snapshotId,
      html
    };
  };

  registrar.registerTool(
    'export_share_html',
    {
      title: 'Export standalone shareable HTML build report',
      description:
        'Generate a self-contained single-file HTML report (sheet, PoB metrics, resistances, diagnostics, official zh-rCN tree scan, gear/gems, roadmap/TODOs; no POESESSID or private stash) suitable for sharing with friends.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        outPath: z.string().optional().describe('Optional custom absolute output path for the .html file')
      }
    },
    async (args) => {
      try {
        const res = await buildAndWriteShareHtml(args);
        return okResult(
          `已导出独立离线分享页：${res.path}（角色：${res.characterName} · 快照 ${res.snapshotId} · ${(res.bytes / 1024).toFixed(1)} KB；已脱敏，不含登录态与私密仓库）`,
          {
            path: res.path,
            fileName: res.fileName,
            bytes: res.bytes,
            game: res.game,
            characterName: res.characterName,
            snapshotId: res.snapshotId
          }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_export_share_html',
    {
      title: 'App export standalone shareable HTML report',
      description: 'Generate and save a self-contained single-file HTML report from the UI topbar.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await buildAndWriteShareHtml(args);
        return okResult('ok', res);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_update_session',
    {
      title: 'App update local POESESSID cookie file',
      description:
        'App-only local write to pipeline session.txt (never exposed to the LLM). ' +
        'Accepts a bare 32-hex value or full Cookie string, persists locally, and optionally runs a live probe.',
      inputSchema: {
        cookie: z.string().min(16).describe('Raw 32-hex value or full Cookie header string'),
        probe: z.boolean().optional().describe('Run a live market API check immediately after writing (default true)')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const written = runtime.writeSessionCookie(args.cookie);
        if (!written.ok) {
          return errResult(new Error(written.error ?? '写入 session.txt 失败'));
        }
        let status = runtime.readSessionStatus();
        let probe: Record<string, unknown> | null = null;
        if (args.probe !== false) {
          try {
            await runtime.upstream.getMyMarket({
              game: 'poe1',
              mode: 'listings',
              limit: 1,
              cacheMode: 'live'
            });
            probe = { ok: true, message: '市集 API 可访问，cookie 有效' };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            probe = { ok: false, message };
            if (/AUTH_EXPIRED|HTTP 401|Unauthorized/i.test(message)) {
              status = {
                ...status,
                expired: true,
                hint: '新写入的登录态校验返回 401，请确认浏览器已重新登录官网并复制最新值'
              };
            }
          }
        }
        // Never echo or log the cookie value itself.
        return okResult('ok', {
          ok: true,
          savedAt: written.savedAt ?? null,
          sessionFile: written.sessionFile ?? null,
          status,
          probe
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // App-only PoB1 / PoB2 engine lifecycle management (status, check update, local path, install/update, restart)
  registrar.registerTool(
    'app_pob_env_status',
    {
      title: 'App inspect PoB1/PoB2 engine status',
      description: 'Inspect local PoB1/PoB2 install paths, versions, CN translate tables, and optionally check GitHub latest release tags.',
      inputSchema: {
        checkRemote: z.boolean().optional().describe('Query GitHub /releases/latest for PoB1 & PoB2 (default false)')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const status = await getPobEnvStatus({ checkRemote: Boolean(args.checkRemote) });
        return okResult('ok', status as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_set_path',
    {
      title: 'App set local PoB1/PoB2 path',
      description: 'Validate and register a local PoB1/PoB2 directory in ~/.poe-copilot/config.json, then hot-restart pob-calc-mcp.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).describe('Target game engine'),
        dir: z.string().min(1).describe('Local PoB directory path containing src/HeadlessWrapper.lua and runtime/lua51.dll')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await setPobLocalPath({ game: args.game, dir: args.dir });
        await runtime.upstream.restartPobCalc();
        return okResult('ok', {
          ok: true,
          restarted: true,
          ...res
        } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_start_install',
    {
      title: 'App start async PoB1/PoB2 install or update',
      description: 'Start a background download/update job for PoB1/PoB2 (and PoE1 CN translate tables) and hot-restart pob-calc-mcp on completion.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2', 'all']).optional().describe('Target game: poe1 | poe2 | all (default all)'),
        mode: z.enum(['install', 'update', 'force']).optional().describe('install | update (only if newer) | force'),
        withTranslate: z.boolean().optional().describe('Also install/update PoeCharm zh-rCN translate CSVs for PoE1 (default true)')
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = startPobInstallJob({
          game: args.game ?? 'all',
          mode: args.mode ?? 'update',
          withTranslate: args.withTranslate ?? true,
          onFinished: async () => {
            await runtime.upstream.restartPobCalc();
          }
        });
        return okResult('ok', job as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_poll_install',
    {
      title: 'App poll PoB1/PoB2 install or update job',
      description: 'Poll progress/status of a background PoB install/update job.',
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = pollPobInstallJob(args.jobId);
        if (!job) return errResult(new Error(`未知任务 ID：${args.jobId}`));
        return okResult('ok', job as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_restart_worker',
    {
      title: 'App hot-restart pob-calc-mcp worker',
      description: 'Close and reset the upstream pob-calc-mcp process so it reloads config.json and PoB files on next calculation.',
      inputSchema: {},
      _meta: APP_ONLY_META
    },
    async () => {
      try {
        await runtime.upstream.restartPobCalc();
        const envStatus = await getPobEnvStatus({ checkRemote: false });
        return okResult('ok', {
          ok: true,
          envStatus
        } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // F-011: Per-slot upgrade affix advisor + automated cost-effective market scout
  const formatScoutSummary = (res: Awaited<ReturnType<CopilotRuntime['scoutSlotUpgrade']>>): string => {
    const { advice, scout } = res;
    const freshTag =
      scout.freshness?.source === 'cache'
        ? `[缓存命中 · ${Math.round((scout.freshness.ageSec ?? 0) / 60)}m前]`
        : '[实时查询]';
    const lines: string[] = [
      `# [${advice.priority} ${advice.slotCn}] 自动扫货 Top-${scout.topCandidates.length}（${scout.strategyLabel} · ${freshTag}）`,
      `- 匹配 ${scout.totalMatched} 件（筛查 ${scout.returnedCount} 件） | 建议预算：${advice.estimatedBudget}`,
      scout.tradeUrl ? `- 市集直达链接：${scout.tradeUrl}` : null,
      ...scout.notes.map((n) => `- 说明：${n}`)
    ].filter((x): x is string => Boolean(x));

    if (scout.topCandidates.length > 0) {
      lines.push('', '## 性价比 Top 实货');
      for (const c of scout.topCandidates) {
        const title =
          c.listing.item.name && c.listing.item.name !== c.listing.item.typeLine
            ? `${c.listing.item.name}（${c.listing.item.typeLine}）`
            : c.listing.item.typeLine || c.listing.item.baseType;
        const seller = c.listing.seller.account ? ` · @${c.listing.seller.account}` : '';
        const ilvl = c.listing.item.ilvl != null ? ` · iLvl ${c.listing.item.ilvl}` : '';
        lines.push(
          `#${c.rank} [${c.priceText}] ${title}${ilvl}${seller} | 词缀分 ${c.score} · 性价比 ${c.valueScore}`,
          `    ${c.reason}`
        );
      }
    }
    if (scout.eliminated.length > 0) {
      lines.push('', '## 已筛除/排在后面的候选');
      for (const e of scout.eliminated.slice(0, 4)) {
        lines.push(`- [${e.priceText}] ${e.title}：${e.reason}`);
      }
    }
    return lines.join('\n');
  };

  registrar.registerTool(
    'advise_slot_upgrades',
    {
      title: 'Per-slot gear upgrade affix recommendations (PoE1/PoE2)',
      description:
        'Analyze every currently equipped gear slot against character resistance/life/speed/level gaps, build archetype, ' +
        'goal rules, and current wealth; returns priority (P0/P1/P2/keep), recommended bases, must-have & bonus affixes, ' +
        'pitfall warnings, and ready-to-run CN market query hints for manual or automated scouting.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        slot: z.string().optional().describe('Optional filter to a single slot (e.g. Weapon, Belt, Ring, Boots)')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const state = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: false
        });
        const allSlots = state.slotUpgrades ?? [];
        const filtered = args.slot
          ? allSlots.filter(
              (s) =>
                s.slot.toLowerCase() === args.slot.trim().toLowerCase() ||
                s.slotCn.toLowerCase() === args.slot.trim().toLowerCase()
            )
          : allSlots;
        const lines = [
          `# 逐部位装备提升词缀指南 [${game.toUpperCase()} · ${state.snapshot.character.name} Lv${state.snapshot.character.level} · 快照 ${state.snapshot.snapshotId}]`,
          ...filtered.map((s) => {
            const cur = s.currentItem
              ? `${s.currentItem.typeLine}(iLvl${s.currentItem.ilvl ?? '?'} · ${s.currentItem.keyStats.join('/')})`
              : '空槽位';
            const must = s.mustAffixes.map((a) => a.label).join(' / ') || '按流派补强';
            const bases = s.recommendedBases.slice(0, 2).join('、');
            return `- [${s.priority} ${s.verdict}] **${s.slotCn}**（${s.slot}）｜ 当前：${cur}\n  推荐基底：${bases || '不限'} ｜ 必选词缀：${must} ｜ 预算：${s.estimatedBudget}${s.issues.length ? `\n  痛点：${s.issues.join('；')}` : ''}`;
          })
        ];
        return okResult(lines.join('\n'), {
          game,
          snapshotId: state.snapshot.snapshotId,
          characterName: state.snapshot.character.name,
          slots: filtered
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'scout_slot_upgrade',
    {
      title: 'Auto-scout cost-effective CN trade upgrades for a gear slot',
      description:
        'Execute one serial poe-trade-mcp search for the specified gear slot using the advisor recommended affix filters ' +
        '(or an alternate strategy), locally disqualify traps (corrupted/low-match), and return a ranked Top-3 value-for-money ' +
        'shortlist with clickable poe.game.qq.com URL. Respects CN 3 req/5s serial rate limit and 6h cache.',
      inputSchema: {
        game: gameEnum,
        slot: z.string().min(1).describe('Target gear slot, e.g. Weapon, Belt, Ring, Ring2, Boots, Gloves, Helm, BodyArmour, Amulet'),
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        strategyIndex: z.number().int().min(0).max(5).optional().describe('0 = primary query (default), 1+ = alternate query preset'),
        maxPrice: z.number().positive().optional().describe('Override maximum price cap'),
        currency: z.string().optional().describe('Override currency (exalted / chaos / divine)'),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional(),
        topK: z.number().int().min(1).max(8).optional(),
        saveToShoppingList: z.boolean().optional().describe('Also persist the query & trade URL to shopping-list.json')
      }
    },
    async (args) => {
      try {
        const res = await runtime.scoutSlotUpgrade(args);
        return okResult(formatScoutSummary(res), res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'evaluate_gear_candidates',
    {
      title: 'Whole-build gear upgrade evaluation & cost-aware ranking (F-014)',
      description:
        '标准装备对比流程：把市集候选（传 slot）或显式候选（传 variants 的英文 PoB itemText，可一次换多个部位的组合）替换到【当前整套 build】上用 PoB 实算前后对比；返回多维百分比增益（DPS / EHP / 物理承伤 / 生命 / 护盾 / 抗性及上限 / 属性需求 / 移速等）、真实市集标价与折算成本、性价比（分/D）、按目标策略加权的综合分、噪声阈值/被压制/近似重复过滤，以及带推荐重点的排序。请用它取代「孤立看单件装备」或「按词缀分只推三条」的旧做法。PoE2 市集候选自动转 PoB2 物品文本；PoE1 请传英文 itemText 的 variants。',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        slot: z
          .string()
          .optional()
          .describe('Target slot for market scouting, e.g. Helm / BodyArmour / Gloves / Boots / Belt / Ring / Ring2 / Amulet / Weapon / Offhand'),
        strategyIndex: z.number().int().min(0).max(5).optional(),
        maxPrice: z.number().positive().optional(),
        currency: z.string().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional(),
        focus: z
          .enum(['auto', 'dps', 'tank', 'balanced', 'budget', 'resist', 'attribute'])
          .optional()
          .describe('User priority. auto follows goal.strategy.survivalVsDps and baseline resist/attribute deficits'),
        topK: z.number().int().min(1).max(20).optional().describe('How many ranked recommendations to surface (default 8, not 3)'),
        maxCandidates: z.number().int().min(1).max(20).optional().describe('How many market listings to evaluate in PoB (default 12)'),
        budgetDivine: z.number().min(0).optional().describe('Optional budget in Divine; over-budget candidates are flagged'),
        minGainPct: z.number().min(0).max(50).optional().describe('Minimum weighted composite gain % to recommend (default 2.0)'),
        variants: z
          .array(
            z.object({
              id: z.string().optional(),
              label: z.string().optional(),
              changes: z
                .array(
                  z.object({
                    slot: z.string().optional(),
                    slotName: z.string().optional(),
                    itemText: z.string().min(5)
                  })
                )
                .min(1)
                .max(10),
              price: z.number().nullable().optional(),
              currency: z.string().nullable().optional()
            })
          )
          .max(30)
          .optional()
          .describe('Explicit PoB-English item text variants; each may swap several slots (bundle). Omit slot to evaluate only these.'),
        includeMarket: z.boolean().optional().describe('When slot + variants are both given, set false to skip market scouting'),
        allowIncomplete: z
          .boolean()
          .optional()
          .describe('Allow ranking candidates whose CN mods were only partially translated (default: excluded from ranking)')
      }
    },
    async (args) => {
      try {
        const res = await runtime.evaluateGearCandidates(args as Parameters<CopilotRuntime['evaluateGearCandidates']>[0]);
        return okResult(res.text, {
          ...res.evaluation,
          xmlPath: res.xmlPath,
          snapshotId: res.snapshotId
        } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_scout_slot_upgrade',
    {
      title: 'App zero-token auto-scout for a gear slot upgrade',
      description: 'Zero-token UI handler to auto-scout and rank cost-effective market listings for one gear slot.',
      inputSchema: {
        game: gameEnum,
        slot: z.string().min(1),
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        strategyIndex: z.number().int().min(0).max(5).optional(),
        maxPrice: z.number().positive().optional(),
        currency: z.string().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional(),
        topK: z.number().int().min(1).max(8).optional(),
        saveToShoppingList: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.scoutSlotUpgrade(args);
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // F-012: Transition Milestone Cost Tracker & Wealth-vs-Cost History Curves
  const formatMilestoneSummary = (
    payload: Awaited<ReturnType<CopilotRuntime['scanMilestones']>>
  ): string => {
    const latest = payload.latest;
    const rateStr = latest?.exchangeRates?.divineToExalted
      ? `1D ≈ ${latest.exchangeRates.divineToExalted}E`
      : latest?.exchangeRates?.divineToChaos
        ? `1D ≈ ${latest.exchangeRates.divineToChaos}C`
        : '汇率未获取';
    const lines: string[] = [
      `# 转型里程碑造价追踪 [${payload.game.toUpperCase()} · ${payload.characterName} · 历史点 ${payload.history.length} 个]`,
      `- 实时汇率：${rateStr} | 当前身家：${latest?.wealthRawText ?? '未知'}${latest?.wealthDivine != null ? `（约 ${latest.wealthDivine}D）` : ''}`
    ];
    for (const spec of payload.specs) {
      const snapped = latest?.milestones.find((m) => m.milestoneId === spec.id);
      if (!snapped) {
        lines.push(`\n## ${spec.title}（未采样 · ${spec.items.length} 件）`);
        continue;
      }
      const gapD =
        latest?.wealthDivine != null
          ? Math.max(0, Math.round((snapped.remainingCostDivine - latest.wealthDivine) * 100) / 100)
          : null;
      lines.push(
        `\n## ${spec.title}｜剩余造价 **${snapped.remainingCostDivine}D**（总 ${snapped.totalCostDivine}D · 已备 ${snapped.ownedCount}/${snapped.totalCount}${gapD != null ? ` · 差 ${gapD}D` : ''}）`
      );
      if (spec.requirements?.length) {
        lines.push(`- 门槛：${spec.requirements.join(' / ')}`);
      }
      for (const it of snapped.items) {
        const qtyTag = it.quantity > 1 ? ` ×${it.quantity}` : '';
        const dipTag = it.dipAlert ? ` 🟢【${it.dipReason}】` : '';
        const priceTag = it.owned
          ? '✅ 已持有'
          : it.totalPriceDivine != null
            ? `**${it.totalPriceDivine}D** (${it.rawSummary})`
            : `未折算 (${it.rawSummary})`;
        lines.push(`  - ${it.name}${qtyTag}：${priceTag}${dipTag}`);
      }
    }
    return lines.join('\n');
  };

  registrar.registerTool(
    'manage_milestones',
    {
      title: 'Track transition milestone basket costs & wealth-vs-cost history (F-012)',
      description:
        'Read, serially scan live CN market costs, toggle owned status, or upsert/remove build transition milestones ' +
        '(Midgame / Endgame / Alt build baskets). Records Wealth-vs-Milestone-Cost history points in Divine Orbs (using ' +
        'real poecurrency.top exchange rates) and raises dip/bargain alerts when items drop below threshold or 7-day average.',
      inputSchema: {
        action: z.enum(['get', 'scan', 'toggle_owned', 'upsert_milestone', 'remove_milestone']),
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        milestoneId: z.string().optional(),
        itemId: z.string().optional(),
        owned: z.boolean().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional(),
        milestone: z.record(z.unknown()).optional().describe('BuildMilestoneSpec JSON for upsert_milestone')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (args.action === 'scan') {
          const payload = await runtime.scanMilestones({
            game,
            goalId: args.goalId,
            snapshot: args.snapshot,
            milestoneId: args.milestoneId,
            cacheMode: args.cacheMode,
            maxAgeSec: args.maxAgeSec
          });
          return okResult(formatMilestoneSummary(payload), payload as unknown as Record<string, unknown>);
        }
        if (args.action === 'toggle_owned') {
          if (!args.milestoneId || !args.itemId) throw new Error('toggle_owned 需要提供 milestoneId 和 itemId');
          const payload = await runtime.toggleMilestoneItemOwned({
            game,
            goalId: args.goalId,
            milestoneId: args.milestoneId,
            itemId: args.itemId,
            owned: args.owned
          });
          return okResult(formatMilestoneSummary(payload), payload as unknown as Record<string, unknown>);
        }
        const dashboard = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: false
        });
        if (args.action === 'upsert_milestone') {
          if (!args.milestone) throw new Error('upsert_milestone 需要提供 milestone 对象');
          const current = dashboard.activeGoal;
          const prevList = current.milestones ?? [];
          const incoming = args.milestone as unknown as import('@poe-copilot/core').BuildMilestoneSpec;
          const nextList = [
            ...prevList.filter((m) => m.id !== incoming.id),
            incoming
          ];
          const validated = BuildGoalSpecSchema.parse({ ...current, milestones: nextList }) as BuildGoalSpec;
          saveGoalToDir(runtime.cfg.userGoalsDir, validated);
          const payload = runtime.milestones.buildTrackingPayload(
            game,
            dashboard.snapshot.character.name,
            validated.id,
            validated.milestones ?? []
          );
          return okResult(`已保存转型里程碑「${incoming.title}」（${incoming.items?.length ?? 0} 件）`, payload as unknown as Record<string, unknown>);
        }
        if (args.action === 'remove_milestone') {
          if (!args.milestoneId) throw new Error('remove_milestone 需要提供 milestoneId');
          const current = dashboard.activeGoal;
          const nextList = (current.milestones ?? []).filter((m) => m.id !== args.milestoneId);
          const validated = BuildGoalSpecSchema.parse({ ...current, milestones: nextList }) as BuildGoalSpec;
          saveGoalToDir(runtime.cfg.userGoalsDir, validated);
          const payload = runtime.milestones.buildTrackingPayload(
            game,
            dashboard.snapshot.character.name,
            validated.id,
            validated.milestones ?? []
          );
          return okResult(`已移除转型里程碑 ${args.milestoneId}`, payload as unknown as Record<string, unknown>);
        }
        // get
        const payload = runtime.milestones.buildTrackingPayload(
          game,
          dashboard.snapshot.character.name,
          dashboard.activeGoal.id,
          dashboard.activeGoal.milestones ?? []
        );
        return okResult(formatMilestoneSummary(payload), payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_milestone_history',
    {
      title: 'App fetch milestone cost history & basket specs',
      description: 'Zero-token UI handler returning MilestoneTrackingPayload for HistoryView dual curves.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const dashboard = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: false
        });
        const payload = runtime.milestones.buildTrackingPayload(
          game,
          dashboard.snapshot.character.name,
          dashboard.activeGoal.id,
          dashboard.activeGoal.milestones ?? []
        );
        return okResult('ok', payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_milestone_scan',
    {
      title: 'App zero-token serial scan of milestone basket costs',
      description: 'Zero-token UI handler that serially scans unowned milestone items and appends a wealth-vs-cost history point.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        milestoneId: z.string().optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const payload = await runtime.scanMilestones(args);
        return okResult('ok', payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_milestone_toggle_owned',
    {
      title: 'App toggle owned flag on a milestone basket item',
      description: 'Zero-token UI handler toggling owned on one item in build-goal.yaml milestones[].',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        milestoneId: z.string().min(1),
        itemId: z.string().min(1),
        owned: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const payload = await runtime.toggleMilestoneItemOwned(args);
        return okResult('ok', payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // F-014: Upgrade Value-per-Divine & Buy-vs-Craft EV Engine
  // -------------------------------------------------------------------------
  const craftStepSchema = z.object({
    name: z.string().optional(),
    attemptCostDivine: z.number().min(0),
    hitProbability: z.number().gt(0).lte(1),
    brickProbability: z.number().min(0).lt(1).optional(),
    restartOnBrick: z.boolean().optional()
  });

  const craftPlanSchema = z.object({
    baseCostDivine: z.number().min(0),
    attemptCostDivine: z.number().min(0).optional(),
    hitProbability: z.number().gt(0).lte(1).optional(),
    brickProbability: z.number().min(0).lt(1).optional(),
    steps: z.array(craftStepSchema).optional(),
    method: z.string().optional()
  });

  const evCandidateSchema = z.object({
    id: z.string().optional(),
    title: z.string().min(1),
    slot: z.string().optional(),
    deltaDps: z.number().nullable().optional(),
    deltaDpsPct: z.number().nullable().optional(),
    deltaEhp: z.number().nullable().optional(),
    deltaEhpPct: z.number().nullable().optional(),
    deltaPhysMaxHit: z.number().nullable().optional(),
    deltaLife: z.number().nullable().optional(),
    buyPrice: z.object({ amount: z.number().min(0), currency: z.string().min(1) }).nullable().optional(),
    buyPriceDivine: z.number().min(0).nullable().optional(),
    craftPlan: craftPlanSchema.nullable().optional(),
    pobItemText: z.string().optional().describe('Optional PoB item text; auto-runs pob_diff_item if deltas omitted'),
    note: z.string().optional()
  });

  const runUpgradeEv = async (args: {
    game?: GameId;
    strategy?: 'survival-first' | 'balanced' | 'dps-first';
    currentLiquidDivine?: number;
    divPerHour?: number;
    useLiveRates?: boolean;
    candidates: Array<z.infer<typeof evCandidateSchema>>;
  }) => {
    const game: GameId = args.game ?? 'poe1';
    let ctx = runtime.activeContextByGame[game];
    // If a caller supplies a PoB item text but this host process has not built a
    // dashboard yet (cold DSH session), lazily load the active build so the PoB
    // delta step isn't silently skipped. Falls back to cost-only EV on failure.
    if (
      !ctx?.pobXmlPath &&
      args.candidates.some((c) => c.pobItemText && c.deltaDps == null && c.deltaEhp == null)
    ) {
      try {
        await runtime.buildDashboardState({ game, includeUpstreamHealth: false });
        ctx = runtime.activeContextByGame[game];
      } catch {
        /* non-fatal; cost-only EV remains available */
      }
    }
    const rates =
      args.useLiveRates !== false
        ? await runtime.fetchLiveExchangeRates(game, ctx?.league ?? undefined).catch(() => ({ source: 'none' }))
        : { source: 'none' };

    const resolvedCandidates: UpgradeEvCandidateInput[] = [];
    for (const c of args.candidates) {
      let deltaDps = c.deltaDps ?? null;
      let deltaDpsPct = c.deltaDpsPct ?? null;
      let deltaEhp = c.deltaEhp ?? null;
      let deltaEhpPct = c.deltaEhpPct ?? null;
      let deltaPhysMaxHit = c.deltaPhysMaxHit ?? null;
      let deltaLife = c.deltaLife ?? null;

      if (c.pobItemText && deltaDps == null && deltaEhp == null && ctx?.pobXmlPath) {
        try {
          const diff = await runtime.upstream.diffPobItem({
            game,
            xmlPath: ctx.pobXmlPath,
            slotName: c.slot,
            itemText: c.pobItemText
          });
          deltaDps = diff.delta.primaryDps;
          deltaDpsPct = diff.delta.primaryDpsPct ?? null;
          deltaEhp = diff.delta.totalEhp;
          const beforeEhp = diff.before?.defence?.totalEhp;
          deltaEhpPct = beforeEhp && beforeEhp > 0 ? Math.round((diff.delta.totalEhp / beforeEhp) * 1000) / 10 : null;
          deltaPhysMaxHit = diff.delta.physMaxHit;
          deltaLife = diff.delta.life;
        } catch {
          // non-fatal; proceed with cost-only EV evaluation
        }
      }

      resolvedCandidates.push({
        id: c.id,
        title: c.title,
        slot: c.slot ?? null,
        deltaDps,
        deltaDpsPct,
        deltaEhp,
        deltaEhpPct,
        deltaPhysMaxHit,
        deltaLife,
        buyPrice: c.buyPrice ?? null,
        buyPriceDivine: c.buyPriceDivine ?? null,
        craftPlan: c.craftPlan ?? null,
        note: c.note ?? null
      });
    }

    return evaluateUpgradeEv({
      candidates: resolvedCandidates,
      rates,
      strategy: args.strategy ?? 'balanced',
      currentLiquidDivine: args.currentLiquidDivine ?? null,
      divPerHour: args.divPerHour ?? null
    });
  };

  registrar.registerTool(
    'evaluate_upgrade_ev',
    {
      title: 'Rank upgrades by DPS/EHP per Divine & Buy-vs-Craft EV (mean/P80/P90)',
      description:
        'Deterministically rank gear upgrade candidates by DPS/EHP per Divine, exact geometric craft EV ' +
        '(mean / P50 / P63 / P80 / P90 safety budget with brick restarts), Buy-vs-Craft verdict, and hours_to_fund. ' +
        'Automatically uses live poecurrency.top exchange rates and optionally runs pob_diff_item when pobItemText is supplied.',
      inputSchema: {
        game: gameEnum,
        strategy: z.enum(['survival-first', 'balanced', 'dps-first']).optional(),
        currentLiquidDivine: z.number().min(0).optional(),
        divPerHour: z.number().positive().optional(),
        useLiveRates: z.boolean().optional(),
        candidates: z.array(evCandidateSchema).min(1)
      }
    },
    async (args) => {
      try {
        const report = await runUpgradeEv(args);
        return okResult(report.summaryText, report as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_evaluate_upgrade_ev',
    {
      title: 'App zero-token upgrade EV & Buy-vs-Craft calculator',
      description: 'Zero-token UI calculator for Buy-vs-Craft EV (mean/P50/P80/P90) and DPS/EHP per Divine ranking.',
      inputSchema: {
        game: gameEnum,
        strategy: z.enum(['survival-first', 'balanced', 'dps-first']).optional(),
        currentLiquidDivine: z.number().min(0).optional(),
        divPerHour: z.number().positive().optional(),
        useLiveRates: z.boolean().optional(),
        candidates: z.array(evCandidateSchema).min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const report = await runUpgradeEv(args);
        return okResult('ok', report as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // F-015: Milestone-Diff Loot Filter Generator & Validator (PoE1 + PoE2 1.0)
  // -------------------------------------------------------------------------
  const resolveGameFilterDir = (game: GameId): string => {
    const folder = game === 'poe2' ? 'Path of Exile 2' : 'Path of Exile';
    return path.join(os.homedir(), 'Documents', 'My Games', folder);
  };

  const buildMilestoneFilter = async (args: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    extraBaseTypes?: string[];
    extraUniques?: string[];
    minItemLevel?: number;
    saveToGameDir?: boolean;
  }) => {
    const game: GameId = args.game ?? 'poe1';
    const dashboard = await runtime.buildDashboardState({
      game,
      goalId: args.goalId,
      snapshot: args.snapshot,
      includeUpstreamHealth: false
    });
    const knownBaseTypes = await runtime.gamedata.getKnownBaseTypes(game).catch(() => new Set<string>());
    const generated = generateMilestoneFilterPatch({
      game,
      snapshot: dashboard.snapshot,
      goal: dashboard.activeGoal,
      report: dashboard.report,
      shoppingList: dashboard.shoppingList ?? [],
      extraBaseTypes: args.extraBaseTypes,
      extraUniques: args.extraUniques,
      minItemLevel: args.minItemLevel ?? null,
      knownBaseTypes
    });

    let savedPath: string | null = null;
    if (args.saveToGameDir) {
      const targetDir = resolveGameFilterDir(game);
      fs.mkdirSync(targetDir, { recursive: true });
      // Always write under our dedicated `poe_copilot_*.filter` prefix so we NEVER overwrite user/NeverSink filters.
      savedPath = path.join(targetDir, generated.fileName);
      fs.writeFileSync(savedPath, generated.filterText, 'utf8');
    }
    return { ...generated, savedPath };
  };

  registrar.registerTool(
    'generate_loot_filter',
    {
      title: 'Generate build-aware milestone-diff .filter patch (PoE1 / PoE2 1.0)',
      description:
        'Generate a validated PoE1 or PoE2 1.0 `.filter` patch spotlighting ONLY the next-tier upgrade base types, ' +
        'chase uniques, jewels, and craft materials needed by the character active shopping list, milestones, roadmap, and resist gaps. ' +
        'Optionally saves to Documents/My Games/Path of Exile [2]/poe_copilot_*.filter without overwriting user filters.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        extraBaseTypes: z.array(z.string()).optional(),
        extraUniques: z.array(z.string()).optional(),
        minItemLevel: z.number().int().min(1).max(100).optional(),
        saveToGameDir: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const res = await buildMilestoneFilter(args);
        const summary = [
          `已生成 ${res.game.toUpperCase()} 里程碑过滤器补丁：\`${res.fileName}\`（${res.targetCount} 组目标，${res.validation.blockCount} 个规则块，校验 ${res.validation.ok ? '✅ 通过' : `❌ ${res.validation.errors.length} 错`}）`,
          res.savedPath ? `已写入游戏过滤器目录：${res.savedPath}` : '（未写入磁盘；传 saveToGameDir=true 可直接保存至 My Games 过滤器目录）',
          ...res.targets.map((t) => `- [${t.label}] ${t.baseTypes.slice(0, 6).join(' / ')} — ${t.reason}`)
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'validate_loot_filter',
    {
      title: 'Validate a PoE1 or PoE2 1.0 .filter file or text',
      description:
        'Check a `.filter` script (raw text or local filePath) for syntax errors, PoE1-vs-PoE2 cross-game keyword ' +
        'mistakes (e.g. LinkedSockets/ElderItem in PoE2 1.0), RGB/FontSize/Sound ranges, and local PoB BaseType existence.',
      inputSchema: {
        game: gameEnum,
        filterText: z.string().optional(),
        filePath: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let text = args.filterText ?? '';
        if (!text && args.filePath) {
          text = fs.readFileSync(path.resolve(args.filePath), 'utf8');
        }
        if (!text.trim()) throw new Error('请提供 filterText 或有效的 filePath');
        const knownBaseTypes = await runtime.gamedata.getKnownBaseTypes(game).catch(() => new Set<string>());
        const report = validateLootFilter(text, { game, knownBaseTypes });
        const summary = [
          `[${game.toUpperCase()} 过滤器校验] ${report.ok ? '✅ 通过' : `❌ 发现 ${report.errors.length} 个错误`}（${report.blockCount} 个规则块，${report.lineCount} 行，${report.warnings.length} 条告警）`,
          ...report.errors.slice(0, 10).map((e) => `- [ERR L${e.line}] ${e.code}: ${e.message}`),
          ...report.warnings.slice(0, 10).map((w) => `- [WARN L${w.line}] ${w.code}: ${w.message}`)
        ].join('\n');
        return okResult(summary, report as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_generate_loot_filter',
    {
      title: 'App zero-token milestone loot filter generator',
      description: 'Zero-token UI action to generate, validate, and optionally save a milestone-diff .filter patch.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional(),
        extraBaseTypes: z.array(z.string()).optional(),
        extraUniques: z.array(z.string()).optional(),
        minItemLevel: z.number().int().min(1).max(100).optional(),
        saveToGameDir: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await buildMilestoneFilter(args);
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // F-016: Offline PoE1 / PoE2 SQLite FTS5 Gamedata & Anti-Hallucination Search
  // -------------------------------------------------------------------------
  registrar.registerTool(
    'search_gamedata',
    {
      title: 'Search offline PoE1 / PoE2 1.0 SQLite FTS5 knowledge base',
      description:
        'Query the locally indexed PoE1 or PoE2 1.0 gamedata (Gems, BaseTypes, Uniques parsed directly from local PoB ' +
        'src/Data + curated game-scoped mechanics guardrails) via SQLite FTS5 to prevent PoE1<->PoE2 mechanics hallucinations.',
      inputSchema: {
        game: gameEnum,
        query: z.string().describe('Keyword in EN or ZH, e.g. "Oil Grenade", "Withered Wand", "格挡", "预兆"'),
        kind: z.enum(['all', 'gem', 'base', 'unique', 'mechanic']).optional(),
        limit: z.number().int().min(1).max(30).optional(),
        forceRebuild: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const res = await runtime.gamedata.search({
          game,
          query: args.query,
          kind: args.kind ?? 'all',
          limit: args.limit ?? 10,
          forceRebuild: Boolean(args.forceRebuild)
        });
        const lines = [
          `[${res.game.toUpperCase()} 离线知识库 · PoB ${res.pobVersion ?? '未安装'} · ${res.backend}] 索引规模：技能 ${res.indexedCounts.gem} / 底材 ${res.indexedCounts.base} / 暗金 ${res.indexedCounts.unique} / 机制 ${res.indexedCounts.mechanic}；命中 ${res.hits.length} 条：`,
          ...res.warnings.map((w) => `⚠ ${w}`),
          ...res.hits.map((h, i) => `${i + 1}. [${h.kind}] **${h.name}** (${h.category}) — ${h.summary}`)
        ];
        return okResult(lines.join('\n'), res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_search_gamedata',
    {
      title: 'App zero-token offline SQLite FTS5 gamedata search',
      description: 'Zero-token UI query against the local PoE1/PoE2 SQLite FTS5 gamedata & mechanics index.',
      inputSchema: {
        game: gameEnum,
        query: z.string(),
        kind: z.enum(['all', 'gem', 'base', 'unique', 'mechanic']).optional(),
        limit: z.number().int().min(1).max(30).optional(),
        forceRebuild: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.gamedata.search({
          game: args.game ?? 'poe1',
          query: args.query,
          kind: args.kind ?? 'all',
          limit: args.limit ?? 15,
          forceRebuild: Boolean(args.forceRebuild)
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_validate_loot_filter',
    {
      title: 'App zero-token .filter grammar & BaseType validator',
      description: 'Zero-token UI validator checking PoE1/PoE2 1.0 filter syntax, forbidden cross-game keywords, and local BaseTypes.',
      inputSchema: {
        game: gameEnum,
        filterText: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const knownBaseTypes = await runtime.gamedata.getKnownBaseTypes(game).catch(() => new Set<string>());
        const report = validateLootFilter(args.filterText, { game, knownBaseTypes });
        return okResult('ok', report as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // PoB Workbench Sandbox Extensions: Multi-Item Bundle Diff + Gem Simulator
  // -------------------------------------------------------------------------
  const resolveXmlForSandbox = async (game: GameId, xmlPath?: string, snapshot?: string): Promise<string> => {
    if (xmlPath) return xmlPath;
    // Default to the snapshot the panel is showing (ui-state), not the character
    // API's primary character: sandbox simulations must target the build the
    // user is actually looking at. An explicit `snapshot` still wins.
    const preferred = snapshot ?? runtime.preferredSnapshotId(game);
    let snap;
    try {
      snap = await runtime.upstream.getCharacterSnapshot(game, preferred);
    } catch (error) {
      if (snapshot || !preferred) throw error;
      snap = await runtime.upstream.getCharacterSnapshot(game, undefined);
    }
    const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
      characterName: snap.character.name,
      snapshotGeneratedAt: snap.generatedAt
    });
    if (!resolved) {
      throw new Error(`当前快照 ${snap.snapshotId} 无可用的 PoB XML`);
    }
    return resolved;
  };

  registrar.registerTool(
    'pob_simulate_gem',
    {
      title: 'Simulate main-skill gem level, quality, toggle, or support swap in PoB',
      description:
        'Zero-mutation PoB simulation on the active main socket group: adjust gem level/quality, toggle enabled, ' +
        'or swap a support gem by English name and return exact before/after/delta DPS & EHP.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        gemIndex: z.number().int().min(1),
        level: z.number().int().min(1).max(40).optional(),
        quality: z.number().int().min(0).max(30).optional(),
        enabled: z.boolean().optional(),
        replaceWithName: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const xmlPath = await resolveXmlForSandbox(game, args.xmlPath, args.snapshot);
        const res = await runtime.upstream.simulatePobGem({
          game,
          xmlPath,
          gemIndex: args.gemIndex,
          level: args.level,
          quality: args.quality,
          enabled: args.enabled,
          replaceWithName: args.replaceWithName
        });
        const d = res.delta;
        const summary = [
          `[PoB 宝石试算 · #${res.gemIndex} · ${res.calcMs}ms] ${res.beforeGem.name} (${res.beforeGem.level}/${res.beforeGem.quality}) → ${res.afterGem.name} (${res.afterGem.level}/${res.afterGem.quality})`,
          `ΔDPS ${d.primaryDps >= 0 ? '+' : ''}${d.primaryDps} (${d.primaryDpsPct != null ? `${d.primaryDpsPct >= 0 ? '+' : ''}${d.primaryDpsPct}%` : '—'}) | ΔEHP ${d.totalEhp >= 0 ? '+' : ''}${d.totalEhp}`
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_simulate_gem',
    {
      title: 'App zero-token PoB gem level/quality/support simulator',
      description: 'Zero-token UI gem sandbox simulation returning exact before/after/delta metrics.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        gemIndex: z.number().int().min(1),
        level: z.number().int().min(1).max(40).optional(),
        quality: z.number().int().min(0).max(30).optional(),
        enabled: z.boolean().optional(),
        replaceWithName: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const xmlPath = await resolveXmlForSandbox(game, args.xmlPath, args.snapshot);
        const res = await runtime.upstream.simulatePobGem({
          game,
          xmlPath,
          gemIndex: args.gemIndex,
          level: args.level,
          quality: args.quality,
          enabled: args.enabled,
          replaceWithName: args.replaceWithName
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  registrar.registerTool(
    'app_pob_diff_bundle',
    {
      title: 'App zero-token PoB multi-item swap sandbox (with optional total price D)',
      description:
        'Zero-token UI multi-slot item swap sandbox calling pob_diff_bundles to evaluate 1..N simultaneous gear swaps ' +
        'and compute net ΔDPS/ΔEHP/ΔResists plus per-Divine value when totalPriceDivine is provided.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        changes: z
          .array(
            z.object({
              slotName: z.string().optional(),
              itemText: z.string().min(5)
            })
          )
          .min(1)
          .max(10),
        totalPriceDivine: z.number().min(0).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const xmlPath = await resolveXmlForSandbox(game, args.xmlPath, args.snapshot);
        const bundle = await runtime.upstream.diffPobBundles({
          game,
          xmlPath,
          variants: [
            {
              id: 'sandbox-bundle',
              label: `联调 ${args.changes.length} 件`,
              changes: args.changes,
              price: args.totalPriceDivine ?? null,
              currency: args.totalPriceDivine != null ? 'divine' : null
            }
          ]
        });
        const entry = bundle.results[0];
        if (!entry || !entry.ok || !entry.after || !entry.delta) {
          throw new Error(entry?.error || 'PoB 多件联调计算失败');
        }
        return okResult('ok', {
          game,
          before: bundle.before,
          after: entry.after,
          delta: entry.delta,
          changes: entry.changes ?? [],
          totalPriceDivine: args.totalPriceDivine ?? null,
          calcMs: bundle.calcMs
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );
}
