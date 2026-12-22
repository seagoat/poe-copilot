import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { BuildGoalSpec, GameId } from './types.js';

const TradeQueryHintSchema = z.object({
  label: z.string(),
  game: z.enum(['poe1', 'poe2']).optional(),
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
  limit: z.number().int().min(1).max(40).optional()
});

const ResistTargetSpecSchema = z.object({
  cap: z.number(),
  verifiedCurrent: z.number().optional(),
  verifiedSnapshotId: z.string().optional(),
  baselineOffset: z.number().optional(),
  recommendedFix: z.string().optional(),
  tradeHint: TradeQueryHintSchema.optional()
});

const GemTargetRuleSchema = z.object({
  nameMatch: z.string(),
  isSupport: z.boolean(),
  minLevel: z.number().int().optional(),
  minQuality: z.number().int().optional(),
  note: z.string().optional()
});

const SlotCheckRuleSchema = z.object({
  id: z.string(),
  slot: z.string(),
  title: z.string(),
  severity: z.enum(['red', 'yellow']).optional(),
  itemMatch: z.string().optional(),
  requireModRegex: z.string().optional(),
  forbidModRegex: z.string().optional(),
  numericModRegex: z.string().optional(),
  numericMatchMode: z.enum(['max', 'min', 'first']).optional(),
  minValue: z.number().optional(),
  minMatches: z.number().int().min(1).optional(),
  suggestedAction: z.string(),
  tradeHint: TradeQueryHintSchema.optional()
});

const UpgradeRoadmapItemSchema = z.object({
  id: z.string(),
  order: z.number().int(),
  title: z.string(),
  slot: z.string().optional(),
  estimatedCost: z.string(),
  priority: z.enum(['P0', 'P1', 'P2']),
  rationale: z.string(),
  craftOrBuy: z.enum(['buy', 'craft', 'farm']),
  tradeHint: TradeQueryHintSchema.optional()
});

const ReservedStashItemSchema = z.object({
  location: z.string(),
  item: z.string(),
  purpose: z.string()
});

const GoalInitialTodoSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  priority: z.enum(['P0', 'P1', 'P2']),
  category: z.string(),
  gapCode: z.string().optional()
});

const MilestoneItemSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slot: z.string().optional(),
  quantity: z.number().int().min(1).max(99).optional(),
  owned: z.boolean().optional(),
  alertMaxDivine: z.number().positive().optional(),
  fallbackPriceDivine: z.number().nonnegative().optional(),
  note: z.string().optional(),
  query: TradeQueryHintSchema.omit({ label: true })
});

const BuildMilestoneSpecSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  stage: z.string().optional(),
  color: z.string().optional(),
  minLevel: z.number().int().min(1).max(100).optional(),
  requirements: z.array(z.string()).optional(),
  notes: z.string().optional(),
  items: z.array(MilestoneItemSpecSchema).default([])
});

export const BuildGoalSpecSchema = z.object({
  id: z.string().min(1),
  game: z.enum(['poe1', 'poe2']),
  title: z.string().min(1),
  characterName: z.string().min(1),
  league: z.string().optional(),
  mainSkill: z.string().optional(),
  archetype: z.string().min(1),
  referenceBuild: z.string().optional(),
  pobXmlPath: z.string().optional(),
  strategy: z.object({
    budgetTier: z.string(),
    contentTarget: z.string(),
    craftPreference: z.enum(['buy', 'hybrid', 'self-craft']),
    survivalVsDps: z.enum(['survival-first', 'balanced', 'dps-first']),
    notes: z.array(z.string()).optional()
  }),
  resistTargets: z
    .object({
      fire: ResistTargetSpecSchema.optional(),
      cold: ResistTargetSpecSchema.optional(),
      lightning: ResistTargetSpecSchema.optional(),
      chaos: ResistTargetSpecSchema.optional()
    })
    .optional(),
  gemTargets: z.array(GemTargetRuleSchema).optional(),
  slotChecks: z.array(SlotCheckRuleSchema).optional(),
  flaskRules: z
    .object({
      checkUtilityOverlap: z.boolean().optional(),
      requireAutoUseEnchant: z.boolean().optional(),
      requireBleedImmunityOnLifeFlask: z.boolean().optional()
    })
    .optional(),
  poe2Rules: z
    .object({
      minSpirit: z.number().optional(),
      checkAugmentSockets: z.boolean().optional(),
      minSkillLevel: z.number().optional()
    })
    .optional(),
  upgradeRoadmap: z.array(UpgradeRoadmapItemSchema).default([]),
  milestones: z.array(BuildMilestoneSpecSchema).default([]),
  reservedStash: z.array(ReservedStashItemSchema).default([]),
  mechanicsNotes: z.array(z.string()).default([]),
  initialTodos: z.array(GoalInitialTodoSchema).default([])
});

export function parseBuildGoalYaml(yamlText: string): BuildGoalSpec {
  const parsed = YAML.parse(yamlText);
  return BuildGoalSpecSchema.parse(parsed) as BuildGoalSpec;
}

export function serializeBuildGoalYaml(spec: BuildGoalSpec): string {
  const validated = BuildGoalSpecSchema.parse(spec);
  return YAML.stringify(validated, { lineWidth: 100 });
}

export function loadGoalsFromDir(dirPath: string): BuildGoalSpec[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const goals: BuildGoalSpec[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(ya?ml)$/i.test(entry.name)) continue;
    const raw = fs.readFileSync(path.join(dirPath, entry.name), 'utf8');
    goals.push(parseBuildGoalYaml(raw));
  }
  return goals.sort((a, b) => a.id.localeCompare(b.id));
}

export function saveGoalToDir(dirPath: string, spec: BuildGoalSpec): string {
  const validated = BuildGoalSpecSchema.parse(spec) as BuildGoalSpec;
  fs.mkdirSync(dirPath, { recursive: true });
  const safeId = validated.id.replace(/[^a-zA-Z0-9_-]/g, '-');
  const filePath = path.join(dirPath, `${safeId}.yaml`);
  fs.writeFileSync(filePath, serializeBuildGoalYaml(validated), 'utf8');
  return filePath;
}

export function createDefaultFallbackGoal(game: GameId, characterName: string, league?: string | null): BuildGoalSpec {
  return {
    id: `${game}-default`,
    game,
    title: `${game.toUpperCase()} 默认构筑基线`,
    characterName,
    league: league ?? undefined,
    archetype: '未定标（请在对话中与 Copilot 校准目标）',
    strategy: {
      budgetTier: '待确认',
      contentTarget: '异界 T16',
      craftPreference: 'hybrid',
      survivalVsDps: 'balanced'
    },
    resistTargets:
      game === 'poe1'
        ? {
            fire: { cap: 75 },
            cold: { cap: 75 },
            lightning: { cap: 75 },
            chaos: { cap: 75 }
          }
        : {
            fire: { cap: 75 },
            cold: { cap: 75 },
            lightning: { cap: 75 },
            chaos: { cap: 75 }
          },
    flaskRules: game === 'poe1' ? { checkUtilityOverlap: true, requireAutoUseEnchant: true } : undefined,
    poe2Rules: game === 'poe2' ? { checkAugmentSockets: true, minSkillLevel: 18 } : undefined,
    upgradeRoadmap: [],
    milestones: [],
    reservedStash: [],
    mechanicsNotes: [],
    initialTodos: []
  };
}

export function selectGoalForCharacter(
  goals: BuildGoalSpec[],
  game: GameId,
  characterName?: string | null,
  goalId?: string | null
): BuildGoalSpec {
  if (goalId) {
    const exact = goals.find((g) => g.id === goalId);
    if (exact) return exact;
  }
  const sameGame = goals.filter((g) => g.game === game);
  if (characterName) {
    const byChar = sameGame.find((g) => g.characterName === characterName);
    if (byChar) return byChar;
    // Strict character isolation: never bind another character's goal to a new character
    return createDefaultFallbackGoal(game, characterName);
  }
  if (sameGame.length > 0) return sameGame[0];
  return createDefaultFallbackGoal(game, characterName ?? `${game}-hero`);
}
