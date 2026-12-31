import test from 'node:test';
import assert from 'node:assert/strict';
import { CopilotRuntime, defineCopilotTools, loadServerConfig, type ToolRegistrar } from '../index.js';

interface Collected {
  name: string;
  definition: { title?: string; description?: string; inputSchema?: Record<string, unknown> };
  handler: (args: any) => unknown;
}

/**
 * The tool table is the contract every host shares (MCP stdio, DSH bridge).
 * This test pins its shape so a host can rely on names and handlers existing.
 */
function collectTools(): Map<string, Collected> {
  const runtime = new CopilotRuntime(loadServerConfig([]));
  const tools = new Map<string, Collected>();
  const registrar: ToolRegistrar = {
    registerTool(name, definition, handler) {
      assert.equal(tools.has(name), false, `duplicate tool name: ${name}`);
      tools.set(name, { name, definition, handler });
      return undefined;
    }
  };
  defineCopilotTools(registrar, runtime);
  return tools;
}

test('tool table registers every copilot tool exactly once', () => {
  const tools = collectTools();
  assert.equal(tools.size, 97, `expected 97 tools, got ${tools.size}`);

  for (const [name, tool] of tools) {
    assert.ok(tool.definition.description, `${name} has no description`);
    assert.equal(typeof tool.handler, 'function', `${name} has no handler`);
  }
});

test('tool table keeps the entrypoints each host depends on', () => {
  const tools = collectTools();
  const required = [
    'open_copilot',
    'diagnose_build',
    'refresh_snapshot',
    'list_goals',
    'manage_todo',
    'search_trade',
    'appraise_item',
    'poe2_read_items',
    'app_get_pob_catalog',
    'app_load_state',
    'app_benchmark_list',
    'pob_diff_item',
    'export_share_html',
    'app_export_share_html',
    'app_update_session',
    'advise_slot_upgrades',
    'scout_slot_upgrade',
    'evaluate_gear_candidates',
    'app_scout_slot_upgrade',
    'manage_milestones',
    'app_milestone_history',
    'app_milestone_scan',
    'app_milestone_toggle_owned',
    'evaluate_upgrade_ev',
    'app_evaluate_upgrade_ev',
    'generate_loot_filter',
    'validate_loot_filter',
    'app_generate_loot_filter',
    'search_gamedata',
    'app_search_gamedata',
    'app_validate_loot_filter',
    'pob_simulate_gem',
    'app_pob_simulate_gem',
    'app_pob_diff_bundle'
  ];
  for (const name of required) {
    assert.ok(tools.has(name), `missing tool: ${name}`);
  }
});
