import type { GameId } from './types.js';

export type SupplementModuleId =
  | 'spectres'
  | 'animateGuardian'
  | 'wickermanViscera'
  | 'weaponSetSpirit'
  | 'customMods';

export interface SupplementModuleSpec {
  id: SupplementModuleId;
  game: GameId | 'both';
  title: string;
  shortLabel: string;
  seasonal: boolean;
  /** Optional regex matched against league name (case-insensitive). When set, module is active only in matching leagues. */
  leaguePattern?: RegExp;
  /** Human-readable league badge when seasonal. */
  seasonTag?: string;
}

export interface SupplementModuleState {
  id: SupplementModuleId;
  enabled: boolean;
  seasonal: boolean;
  title: string;
  shortLabel: string;
  seasonTag?: string;
  reason?: string;
}

export interface SupplementCapabilities {
  game: GameId;
  league: string | null;
  activeModules: SupplementModuleId[];
  modules: Record<SupplementModuleId, SupplementModuleState>;
  cardTitle: string;
  chatPrompt: (characterName: string) => string;
}

/**
 * Declarative registry of per-(game, league) character supplement modules.
 *
 * Adding a future PoE1 (e.g. S32) or PoE2 league mechanic only requires
 * appending a new entry here — UI sections, summaries, and chat prompts
 * adapt automatically while older league data stays preserved read-only.
 */
export const SUPPLEMENT_MODULE_REGISTRY: readonly SupplementModuleSpec[] = [
  {
    id: 'spectres',
    game: 'poe1',
    title: '召唤灵体 Spectres',
    shortLabel: '灵体',
    seasonal: false
  },
  {
    id: 'animateGuardian',
    game: 'poe1',
    title: '幻化守卫装备 Animate Guardian',
    shortLabel: '幻化守卫',
    seasonal: false
  },
  {
    id: 'wickermanViscera',
    game: 'poe1',
    title: '柳条人脏器 Wickerman',
    shortLabel: '柳条人',
    seasonal: true,
    leaguePattern: /s31|柳条|死灵|necropolis/i,
    seasonTag: 'PoE1 S31'
  },
  {
    id: 'weaponSetSpirit',
    game: 'poe2',
    title: '武器组与精魂备注 Weapon Set / Spirit',
    shortLabel: '武器组/精魂',
    seasonal: false
  },
  {
    id: 'customMods',
    game: 'both',
    title: 'PoB 生效自定义战斗词缀',
    shortLabel: '战斗假设',
    seasonal: false
  }
];

export function getSupplementCapabilities(
  game: GameId,
  league?: string | null
): SupplementCapabilities {
  const cleanLeague = typeof league === 'string' && league.trim() ? league.trim() : null;
  const modules = {} as Record<SupplementModuleId, SupplementModuleState>;
  const activeModules: SupplementModuleId[] = [];

  for (const spec of SUPPLEMENT_MODULE_REGISTRY) {
    let enabled = spec.game === 'both' || spec.game === game;
    let reason: string | undefined;

    if (!enabled) {
      reason = spec.game === 'poe1' ? '仅 PoE1 可用' : '仅 PoE2 可用';
    } else if (spec.leaguePattern) {
      if (!cleanLeague || !spec.leaguePattern.test(cleanLeague)) {
        enabled = false;
        reason = spec.seasonTag ? `仅 ${spec.seasonTag} 赛季机制` : '非当前赛季机制';
      }
    }

    modules[spec.id] = {
      id: spec.id,
      enabled,
      seasonal: spec.seasonal,
      title: spec.title,
      shortLabel: spec.shortLabel,
      ...(spec.seasonTag ? { seasonTag: spec.seasonTag } : {}),
      ...(reason ? { reason } : {})
    };
    if (enabled) activeModules.push(spec.id);
  }

  const headerLabels = activeModules.map((id) => modules[id].shortLabel);
  const cardTitle = `角色扩展配置（${headerLabels.join(' / ')}）`;

  const chatPrompt = (characterName: string): string => {
    if (game === 'poe2') {
      return `我想补充 PoE2 角色「${characterName}」的武器组切换说明、精魂（Spirit）保留分配和战斗假设词缀（我可以直接发截图或中文描述给你），请帮我整理成规范的 PoB2 词缀并写入侧表。`;
    }
    const items = activeModules
      .filter((id) => id !== 'customMods')
      .map((id) => modules[id].shortLabel);
    const itemsText = items.length > 0 ? `${items.join('、')}和战斗假设` : '战斗假设词缀';
    return `我想补充角色「${characterName}」的${itemsText}（我可以直接发截图或中文描述给你），请帮我转成 100% 合法的 PoB ID 和完整词缀写入 character-mcp 侧表。`;
  };

  return {
    game,
    league: cleanLeague,
    activeModules,
    modules,
    cardTitle,
    chatPrompt
  };
}
