import React, { useEffect, useMemo, useState } from 'react';
import type {
  BenchmarkDiffReport,
  BenchmarkSummary,
  BuildGoalSpec,
  CharacterSnapshot,
  DiscoveredBuildGuide,
  GameId,
  NinjaLeagueMetaOverview,
  NinjaMetaStatEntry,
  PinnedBenchmark,
  WealthSummary
} from '@poe-copilot/core';

interface Poe2WealthInfo {
  divine: number | null;
  exalted: number | null;
  yesterdayDivine: number | null;
  yesterdayExalted: number | null;
}

interface BenchmarkViewProps {
  game: GameId;
  snapshot: CharacterSnapshot;
  activeGoal?: BuildGoalSpec | null;
  playerXmlPath: string | null;
  pinnedBenchmark: PinnedBenchmark | null;
  wealth: WealthSummary | null;
  poe2Wealth?: Poe2WealthInfo | null;
  canCallServer: boolean;
  canMessage: boolean;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onSendChat: (text: string) => void;
  onPinnedChange: (pinned: PinnedBenchmark | null) => void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

type ExploreTab = 'ascendancy' | 'base_class' | 'season_hot' | 'manual';

interface ClassFamily {
  baseEn: string;
  baseCn: string;
  ascendancies: Array<{ en: string; cn: string }>;
}

const POE1_CLASS_FAMILIES: ClassFamily[] = [
  {
    baseEn: 'Witch',
    baseCn: '女巫',
    ascendancies: [
      { en: 'Necromancer', cn: '死灵师' },
      { en: 'Elementalist', cn: '元素使' },
      { en: 'Occultist', cn: '秘术家' }
    ]
  },
  {
    baseEn: 'Shadow',
    baseCn: '暗影刺客',
    ascendancies: [
      { en: 'Assassin', cn: '刺客' },
      { en: 'Trickster', cn: '欺诈师' },
      { en: 'Saboteur', cn: '破坏者' }
    ]
  },
  {
    baseEn: 'Ranger',
    baseCn: '游侠',
    ascendancies: [
      { en: 'Deadeye', cn: '锐眼' },
      { en: 'Warden', cn: '守望者' },
      { en: 'Pathfinder', cn: '追猎者' }
    ]
  },
  {
    baseEn: 'Duelist',
    baseCn: '决斗者',
    ascendancies: [
      { en: 'Slayer', cn: '处刑者' },
      { en: 'Gladiator', cn: '卫士' },
      { en: 'Champion', cn: '冠军' }
    ]
  },
  {
    baseEn: 'Marauder',
    baseCn: '野蛮人',
    ascendancies: [
      { en: 'Juggernaut', cn: '勇士' },
      { en: 'Berserker', cn: '暴徒' },
      { en: 'Chieftain', cn: '酋长' }
    ]
  },
  {
    baseEn: 'Templar',
    baseCn: '圣堂武僧',
    ascendancies: [
      { en: 'Inquisitor', cn: '判官' },
      { en: 'Hierophant', cn: '圣宗' },
      { en: 'Guardian', cn: '守护者' }
    ]
  },
  {
    baseEn: 'Scion',
    baseCn: '贵族',
    ascendancies: [{ en: 'Ascendant', cn: '升华使徒' }]
  }
];

const POE2_CLASS_FAMILIES: ClassFamily[] = [
  {
    baseEn: 'Shadow',
    baseCn: '暗影',
    ascendancies: [
      { en: 'Infiltrator', cn: '潜行者' },
      { en: 'Assassin', cn: '刺客' },
      { en: 'Trickster', cn: '欺诈师' }
    ]
  },
  {
    baseEn: 'Ranger',
    baseCn: '游侠',
    ascendancies: [
      { en: 'Deadeye', cn: '锐眼' },
      { en: 'Pathfinder', cn: '追猎者' }
    ]
  },
  {
    baseEn: 'Huntress',
    baseCn: '女猎手',
    ascendancies: [
      { en: 'Amazon', cn: '亚马逊' },
      { en: 'Ritualist', cn: '仪祭师' }
    ]
  },
  {
    baseEn: 'Witch',
    baseCn: '女巫',
    ascendancies: [
      { en: 'Infernalist', cn: '狱火师' },
      { en: 'Blood Mage', cn: '血法师' },
      { en: 'Lich', cn: '巫妖' },
      { en: 'Abyssal Lich', cn: '深渊巫妖' }
    ]
  },
  {
    baseEn: 'Sorceress',
    baseCn: '魔巫',
    ascendancies: [
      { en: 'Stormweaver', cn: '风暴编织者' },
      { en: 'Chronomancer', cn: '时空术士' },
      { en: 'Disciple of Varashta', cn: '瓦拉什塔门徒' }
    ]
  },
  {
    baseEn: 'Monk',
    baseCn: '武僧',
    ascendancies: [
      { en: 'Invoker', cn: '祈求者' },
      { en: 'Acolyte of Chayula', cn: '夏乌拉侍僧' }
    ]
  },
  {
    baseEn: 'Mercenary',
    baseCn: '佣兵',
    ascendancies: [
      { en: 'Witchhunter', cn: '猎巫人' },
      { en: 'Gemling Legionnaire', cn: '宝石军团' },
      { en: 'Tactician', cn: '战术家' }
    ]
  },
  {
    baseEn: 'Warrior',
    baseCn: '战士',
    ascendancies: [
      { en: 'Titan', cn: '泰坦' },
      { en: 'Warbringer', cn: '战争使者' },
      { en: 'Smith of Kitava', cn: '奇塔弗铁匠' }
    ]
  },
  {
    baseEn: 'Druid',
    baseCn: '德鲁伊',
    ascendancies: [
      { en: 'Shaman', cn: '萨满' },
      { en: 'Oracle', cn: '先知' }
    ]
  }
];

function resolveClassFamily(game: GameId, rawClassOrAsc: string): {
  family: ClassFamily | null;
  ascCn: string | null;
} {
  const key = rawClassOrAsc.trim().toLowerCase();
  if (!key) return { family: null, ascCn: null };
  const list = game === 'poe2' ? POE2_CLASS_FAMILIES : POE1_CLASS_FAMILIES;
  for (const fam of list) {
    if (fam.baseEn.toLowerCase() === key || fam.baseCn === rawClassOrAsc.trim()) {
      return { family: fam, ascCn: null };
    }
    const asc = fam.ascendancies.find(
      (a) => a.en.toLowerCase() === key || a.cn === rawClassOrAsc.trim()
    );
    if (asc) return { family: fam, ascCn: asc.cn };
  }
  return { family: null, ascCn: null };
}

function getAscCnName(game: GameId, rawAsc: string): string | null {
  const { family, ascCn } = resolveClassFamily(game, rawAsc);
  if (ascCn) return ascCn;
  if (family && family.baseEn.toLowerCase() === rawAsc.trim().toLowerCase()) return family.baseCn;
  return null;
}

const TIER_LABEL: Record<string, string> = {
  leveling: '开荒',
  early: '起步',
  mid: '中配',
  late: '后期',
  endgame: '毕业/顶配',
  ag: '守卫',
  other: '其他'
};

function looksLikeImportablePob(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (/pobb\.in\//i.test(s)) return true;
  if (/\.xml$/i.test(s) || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/')) return true;
  // Raw PoB export codes are long base64-like single-token strings without spaces
  if (!/\s/.test(s) && s.length >= 60 && /^[A-Za-z0-9+/_=-]+$/.test(s)) return true;
  return false;
}

export function BenchmarkView(props: BenchmarkViewProps) {
  const {
    game,
    snapshot,
    activeGoal,
    playerXmlPath,
    pinnedBenchmark,
    wealth,
    poe2Wealth,
    canCallServer,
    canMessage,
    onCallServer,
    onSendChat,
    onPinnedChange,
    onToast,
    onError
  } = props;

  const currentAsc = (snapshot.character.className || '').trim();
  const { family: currentFamily, ascCn: currentAscCn } = useMemo(
    () => resolveClassFamily(game, currentAsc),
    [game, currentAsc]
  );

  const [pinBusy, setPinBusy] = useState(false);

  // Meta overviews (poe.ninja)
  const [metaOverviews, setMetaOverviews] = useState<NinjaLeagueMetaOverview[]>([]);
  const [metaLoading, setMetaLoading] = useState(false);
  const [includeHcSsf, setIncludeHcSsf] = useState(false);

  // Local imported benchmark library + 4-dim diff
  const [benchmarks, setBenchmarks] = useState<BenchmarkSummary[]>([]);
  const [selectedBenchId, setSelectedBenchId] = useState('');
  const [selectedItemSetId, setSelectedItemSetId] = useState('');
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [diffReport, setDiffReport] = useState<BenchmarkDiffReport | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  // Unified 4-tab candidate explorer: 同升华 | 同职业 | 本赛季热门 | 手动来源
  const [exploreTab, setExploreTab] = useState<ExploreTab>('ascendancy');
  const [selectedSiblingAsc, setSelectedSiblingAsc] = useState<string>('');
  const [skillFilter, setSkillFilter] = useState('');
  const [discoverPreset, setDiscoverPreset] = useState<'' | 'league_start' | 'sleeper' | 'boss_killer' | 'hc_tank'>('');
  const [excludeChase, setExcludeChase] = useState(true);
  const [guidesByKey, setGuidesByKey] = useState<Record<string, DiscoveredBuildGuide[]>>({});
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  // Manual / Custom source tab inputs
  const [manualInput, setManualInput] = useState('');
  const [manualTitle, setManualTitle] = useState('');

  const wealthSummaryText = useMemo(() => {
    if (game === 'poe2' && poe2Wealth) {
      const d = poe2Wealth.divine ?? 0;
      const e = poe2Wealth.exalted ?? 0;
      return `赛季通货约 ${d}D + ${e}E`;
    }
    if (wealth) {
      return `流动可交易身家 ${wealth.liquidUnbound.divine}D + ${wealth.liquidUnbound.chaos}C（账号绑定 ${wealth.accountBound.divine}D 不可交易）`;
    }
    return '身家暂未统计';
  }, [game, wealth, poe2Wealth]);

  const currentBuildLabel = useMemo(() => {
    const skill = activeGoal?.mainSkill?.trim();
    const ascLabel = currentAscCn ? `${currentAscCn}(${currentAsc})` : currentAsc || '当前角色';
    return skill ? `${ascLabel} · ${skill}` : ascLabel;
  }, [activeGoal?.mainSkill, currentAsc, currentAscCn]);

  // Reset per-character selections when switching game or character ascendancy
  useEffect(() => {
    setExploreTab('ascendancy');
    setSkillFilter('');
    setGuidesByKey({});
    const siblings = (currentFamily?.ascendancies ?? []).filter(
      (a) => a.en.toLowerCase() !== currentAsc.toLowerCase()
    );
    setSelectedSiblingAsc(siblings[0]?.en ?? currentAsc);
  }, [game, currentAsc, currentFamily]);

  const activeDiscoverQueryAsc = useMemo(() => {
    if (exploreTab === 'ascendancy') return currentAsc;
    if (exploreTab === 'base_class') return selectedSiblingAsc || currentFamily?.baseEn || currentAsc;
    return '';
  }, [exploreTab, currentAsc, selectedSiblingAsc, currentFamily]);

  const discoverCacheKey = `${game}|${exploreTab}|${activeDiscoverQueryAsc.toLowerCase()}|${skillFilter.trim().toLowerCase()}|${discoverPreset}|${excludeChase ? 'nochase' : 'all'}`;
  const activeGuides = guidesByKey[discoverCacheKey] ?? [];

  const fetchGuides = async (
    asc: string,
    skill: string,
    cacheKey: string,
    presetOverride?: '' | 'league_start' | 'sleeper' | 'boss_killer' | 'hc_tank',
    excludeChaseOverride?: boolean
  ) => {
    if (!canCallServer) return;
    const presetToUse = presetOverride !== undefined ? presetOverride : discoverPreset;
    const noChase = excludeChaseOverride !== undefined ? excludeChaseOverride : excludeChase;
    setDiscoverBusy(true);
    try {
      const res = await onCallServer<{
        guides: DiscoveredBuildGuide[];
      }>('app_benchmark_discover', {
        game,
        ascendancy: asc.trim() || undefined,
        skillQuery: skill.trim() || undefined,
        ...(presetToUse ? { preset: presetToUse } : {}),
        ...(noChase ? { exclude: ['Mageblood', 'Headhunter', 'Mirror'] } : {}),
        autoImportTop: 0
      });
      setGuidesByKey((prev) => ({ ...prev, [cacheKey]: res.guides ?? [] }));
    } catch {
      // non-fatal online guide discovery failure
    } finally {
      setDiscoverBusy(false);
    }
  };

  const loadInitial = async (forceRefreshMeta = false) => {
    if (!canCallServer) return;
    setMetaLoading(true);
    try {
      const [metaRes, benchRes] = await Promise.all([
        onCallServer<{ overviews: NinjaLeagueMetaOverview[] }>('app_meta_overview', {
          game,
          forceRefresh: forceRefreshMeta
        }),
        onCallServer<{ benchmarks: BenchmarkSummary[] }>('app_benchmark_list', { game })
      ]);
      setMetaOverviews(metaRes.overviews ?? []);
      const list = benchRes.benchmarks ?? [];
      setBenchmarks(list);

      if (list.length > 0 && !list.some((b) => b.id === selectedBenchId)) {
        const pinnedMatch = pinnedBenchmark ? list.find((b) => b.id === pinnedBenchmark.benchmarkId) : null;
        const ascMatch = currentAsc
          ? list.find((b) => (b.ascendancyName || '').toLowerCase().includes(currentAsc.toLowerCase()))
          : null;
        const first = pinnedMatch ?? ascMatch ?? list[0];
        setSelectedBenchId(first.id);
        const preferredStage =
          (pinnedMatch && pinnedBenchmark?.itemSetId
            ? first.stages.find((s) => s.itemSetId === pinnedBenchmark.itemSetId)
            : null) ??
          first.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
          first.stages.find((s) => s.tier === 'late' && !s.hasMageblood) ??
          first.stages.find((s) => s.tier !== 'ag' && s.tier !== 'leveling') ??
          first.stages[0];
        setSelectedItemSetId(preferredStage?.itemSetId ?? '');
      } else if (list.length === 0) {
        setSelectedBenchId('');
        setSelectedItemSetId('');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setMetaLoading(false);
    }
  };

  useEffect(() => {
    void loadInitial(false);
  }, [game, currentAsc, canCallServer]);

  // Lazily load online guides for the active explore tab when first opened
  useEffect(() => {
    if (!canCallServer || exploreTab === 'manual') return;
    if (guidesByKey[discoverCacheKey] !== undefined) return;
    void fetchGuides(activeDiscoverQueryAsc, skillFilter, discoverCacheKey);
  }, [exploreTab, activeDiscoverQueryAsc, discoverPreset, excludeChase, canCallServer]);

  const activeBench = benchmarks.find((b) => b.id === selectedBenchId) ?? null;

  // Filter poe.ninja overviews: default to main SC league only unless user toggles HC/SSF
  const visibleOverviews = useMemo(() => {
    if (metaOverviews.length === 0) return [];
    if (includeHcSsf) return metaOverviews;
    const scMain = metaOverviews.filter((ov) => !ov.hardcore && !/ssf|ruthless/i.test(ov.leagueName));
    return scMain.length > 0 ? scMain.slice(0, 1) : metaOverviews.slice(0, 1);
  }, [metaOverviews, includeHcSsf]);

  const filterStatsForTab = (stats: NinjaMetaStatEntry[]): NinjaMetaStatEntry[] => {
    if (exploreTab === 'ascendancy') {
      if (!currentAsc) return stats.slice(0, 6);
      return stats.filter((s) => s.ascendancy.toLowerCase() === currentAsc.toLowerCase());
    }
    if (exploreTab === 'base_class') {
      if (!currentFamily) return stats.slice(0, 8);
      const allowed = new Set([
        currentFamily.baseEn.toLowerCase(),
        ...currentFamily.ascendancies.map((a) => a.en.toLowerCase())
      ]);
      return stats.filter((s) => allowed.has(s.ascendancy.toLowerCase()));
    }
    return stats.slice(0, 10);
  };

  // --- Primary User Flow: Ask Copilot to Evaluate Whether Switching is Worth It ---
  const askEvaluateCandidate = (opts: {
    candidateTitle: string;
    sourceLabel: string;
    ascendancy?: string | null;
    url?: string | null;
    extraContext?: string | null;
  }) => {
    const ascNote = opts.ascendancy
      ? opts.ascendancy.toLowerCase() === currentAsc.toLowerCase()
        ? `同升华（${opts.ascendancy}，无需改升华/重练）`
        : currentFamily?.ascendancies.some((a) => a.en.toLowerCase() === opts.ascendancy!.toLowerCase())
          ? `同职业跨升华（${currentAsc} → ${opts.ascendancy}，仅需洗升华+天赋，不用重新练级）`
          : `跨职业路线（${currentAsc} → ${opts.ascendancy}，需重新练号）`
      : opts.sourceLabel;

    const lines = [
      `帮我评估一下备选 BD「${opts.candidateTitle}」（来源：${opts.sourceLabel} ｜ 切换跨度：${ascNote}）${opts.url ? `\n参考链接/来源：${opts.url}` : ''}${opts.extraContext ? `\n补充信息：${opts.extraContext}` : ''}`,
      `对比我当前角色「${snapshot.character.name}」（Lv${snapshot.character.level} ${currentBuildLabel}，${wealthSummaryText}）：`,
      `1. **要不要换？** 相比我当前这套，刷图手感、单体打 Boss、生存上限分别有什么明显优势和硬伤？`,
      `2. **转型成本高不高？** 核心刚需装备/技能/宝石按国服实时市集算大概需要多少 D/C（附真实查价），我当前身家够不够起步？`,
      `3. **给明确结论**：建议继续深耕当前 BD、只偷师局部思路，还是准备切这套？（只有确定值得换线时，再决定要不要拉取入库当新参考系。）`
    ];
    onSendChat(lines.join('\n'));
  };

  const handleSelectBench = (id: string) => {
    setSelectedBenchId(id);
    const b = benchmarks.find((x) => x.id === id);
    if (b) {
      const preferred =
        b.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
        b.stages.find((s) => s.tier !== 'ag' && s.tier !== 'leveling') ??
        b.stages[0];
      setSelectedItemSetId(preferred?.itemSetId ?? '');
    } else {
      setSelectedItemSetId('');
    }
  };

  const handleImportManual = async () => {
    const raw = manualInput.trim();
    if (!raw || !canCallServer) return;
    setImportBusy(true);
    try {
      const args: Record<string, unknown> = { game, title: manualTitle.trim() || undefined };
      if (/pobb\.in\//i.test(raw)) {
        args.pobbInUrl = raw;
      } else if (/\.xml$/i.test(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/')) {
        args.xmlPath = raw;
      } else {
        args.pobCode = raw;
      }
      const res = await onCallServer<{ imported: BenchmarkSummary[]; benchmarks: BenchmarkSummary[] }>(
        'app_benchmark_import',
        args
      );
      setBenchmarks(res.benchmarks ?? []);
      if (res.imported?.[0]) {
        handleSelectBench(res.imported[0].id);
        onToast(`已入库新参考系：${res.imported[0].title}（${res.imported[0].stages.length} 阶段）`);
      }
      setManualInput('');
      setManualTitle('');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleImportGuide = async (g: DiscoveredBuildGuide) => {
    if (!g.pobbInUrl || !canCallServer) return;
    setImportBusy(true);
    try {
      const title = [g.author, g.version, g.title.slice(0, 48)].filter(Boolean).join(' · ');
      const res = await onCallServer<{ imported: BenchmarkSummary[]; benchmarks: BenchmarkSummary[] }>(
        'app_benchmark_import',
        {
          game,
          pobbInUrl: g.pobbInUrl,
          title,
          tags: [...(g.version ? [g.version] : []), ...(g.author ? [g.author] : []), ...g.tags]
        }
      );
      setBenchmarks(res.benchmarks ?? []);
      if (res.imported?.[0]) {
        handleSelectBench(res.imported[0].id);
        onToast(`已拉取入库：${res.imported[0].title}，可在上方开始四维对标或锁定为主路线`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleRefreshOnline = async () => {
    if (!canCallServer) return;
    setRefreshBusy(true);
    try {
      const res = await onCallServer<{
        checked: number;
        updated: Array<{ id: string; title: string }>;
        unchanged: Array<{ id: string; title: string }>;
        failed: Array<{ id: string; title: string; error: string }>;
        benchmarks: BenchmarkSummary[];
      }>('app_benchmark_refresh', { game });
      if (res.benchmarks) setBenchmarks(res.benchmarks);
      onToast(
        `远程更新检查完成（${res.checked} 份 pobb.in）：更新 ${res.updated.length} / 最新 ${res.unchanged.length}${res.failed.length ? ` / 失败 ${res.failed.length}` : ''}`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshBusy(false);
    }
  };

  const handleRunDiff = async () => {
    if (!selectedBenchId) return;
    setDiffBusy(true);
    try {
      const res = await onCallServer<{ diff: BenchmarkDiffReport }>('app_benchmark_diff', {
        game,
        playerXmlPath: playerXmlPath ?? undefined,
        snapshotId: snapshot.snapshotId,
        benchmarkId: selectedBenchId,
        itemSetId: selectedItemSetId || undefined,
        excludeMageblood: !selectedItemSetId
      });
      setDiffReport(res.diff);
      onToast(`四维对标完成：${res.diff.benchmark.itemSetTitle}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffBusy(false);
    }
  };

  const handlePinBenchmark = async (bench: BenchmarkSummary, itemSetId?: string) => {
    if (!canCallServer) return;
    setPinBusy(true);
    try {
      const stage =
        bench.stages.find((s) => s.itemSetId === itemSetId) ??
        bench.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
        bench.stages[0];
      const res = await onCallServer<{ pinnedBenchmark: PinnedBenchmark | null }>('app_pin_benchmark', {
        action: 'pin',
        game,
        characterName: snapshot.character.name,
        benchmarkId: bench.id,
        benchmarkTitle: bench.title,
        itemSetId: stage?.itemSetId,
        itemSetTitle: stage?.title,
        tier: stage?.tier
      });
      onPinnedChange(res.pinnedBenchmark ?? null);
      onToast(`已锁定主参考路线：${bench.title}${stage ? ` · ${stage.title}` : ''}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinBusy(false);
    }
  };

  const handleUnpinBenchmark = async () => {
    if (!canCallServer) return;
    setPinBusy(true);
    try {
      await onCallServer('app_pin_benchmark', {
        action: 'unpin',
        game,
        characterName: snapshot.character.name
      });
      onPinnedChange(null);
      onToast('已解除主参考路线锁定');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinBusy(false);
    }
  };

  const handleAskRouteDecision = () => {
    const candidateLines = benchmarks
      .map((b, i) => {
        const nonMbStages = b.stages.filter((s) => !s.hasMageblood && s.tier !== 'ag').map((s) => s.title);
        return `${i + 1}. 【${b.title}】(${b.ascendancyName} · ${b.mainSkillName ?? '?'} · ${b.stages.length}阶段 · 来源${b.sourceKind}) | 非魔血阶段：${nonMbStages.slice(0, 3).join(' / ') || '无'}`;
      })
      .join('\n');
    onSendChat(
      `请结合我当前角色「${snapshot.character.name}」(Lv${snapshot.character.level} ${currentBuildLabel}，${wealthSummaryText}) 的现有短板，帮我在以下已入库参考系里做一次选路判断：\n${candidateLines}\n${pinnedBenchmark ? `当前已锁定主路线：${pinnedBenchmark.benchmarkTitle}（${pinnedBenchmark.itemSetTitle ?? '?'}）。` : '当前尚未锁定 PoB 标杆主路线。'}\n请告诉我：1) 哪个方案最贴合我当前阶段和预算？2) 其他方案有哪些单点机制/装备思路值得偷师？3) 我应该锁定哪个方案作为主参考路线，还是维持现状只补局部短板？`
    );
  };

  const siblingAscendancies = useMemo(
    () => (currentFamily?.ascendancies ?? []).filter((a) => a.en.toLowerCase() !== currentAsc.toLowerCase()),
    [currentFamily, currentAsc]
  );

  const canImportManualNow = looksLikeImportablePob(manualInput);

  return (
    <>
      {/* SECTION 1: Current Active Reference & 4-Dim Diff Workbench */}
      <div className="card">
        <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              🎯 当前参考系与对标工作台
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              专注你现在正在玩的路线；确定要切换新参考系并拉取入库后，在这里做四维对标与锁定
            </div>
          </div>
          <div className="actions-row" style={{ gap: 6 }}>
            {benchmarks.length > 0 && (
              <button
                className="btn btn-xs"
                disabled={refreshBusy || !canCallServer}
                onClick={() => void handleRefreshOnline()}
                title="检查已入库 pobb.in 作者是否更新了最新配置"
              >
                {refreshBusy ? '检查中...' : '检查远程更新'}
              </button>
            )}
            {canMessage && benchmarks.length >= 2 && (
              <button className="btn btn-xs btn-primary" onClick={handleAskRouteDecision}>
                多标杆对比选路
              </button>
            )}
          </div>
        </div>

        {/* Active Reference Summary Banner */}
        {pinnedBenchmark ? (
          <div
            className="appraisal-box"
            style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
          >
            <div>
              <span className="badge badge-green" style={{ marginRight: 6 }}>
                已锁定 PoB 标杆
              </span>
              <strong>{pinnedBenchmark.benchmarkTitle}</strong>
              {pinnedBenchmark.itemSetTitle && (
                <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>
                  阶段：{pinnedBenchmark.itemSetTitle}
                </span>
              )}
              {pinnedBenchmark.reason && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  锁定理由：{pinnedBenchmark.reason}
                </div>
              )}
            </div>
            <button className="btn btn-xs" disabled={pinBusy} onClick={() => void handleUnpinBenchmark()}>
              解除锁定
            </button>
          </div>
        ) : (
          <div className="appraisal-box" style={{ marginTop: 6, padding: '6px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
              <span className="badge badge-info" style={{ fontSize: 10 }}>
                当前构筑目标
              </span>
              <strong>{activeGoal?.title ?? currentBuildLabel}</strong>
              {activeGoal?.mainSkill && (
                <span className="badge badge-green" style={{ fontSize: 10 }}>
                  主技能：{activeGoal.mainSkill}
                </span>
              )}
            </div>
            {activeGoal?.referenceBuild && (
              <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                参照来源：{activeGoal.referenceBuild}
              </div>
            )}
          </div>
        )}

        {/* Local Imported Benchmarks & Diff Runner (only shown when library has items) */}
        {benchmarks.length > 0 ? (
          <>
            {benchmarks.length >= 2 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 6, marginTop: 8 }}>
                {benchmarks.map((b) => {
                  const isPinned = pinnedBenchmark?.benchmarkId === b.id;
                  const isSelected = selectedBenchId === b.id;
                  const nonMbCount = b.stages.filter((s) => !s.hasMageblood && s.tier !== 'ag').length;
                  return (
                    <div
                      key={b.id}
                      className="appraisal-box"
                      style={{
                        padding: '6px 8px',
                        borderColor: isPinned ? 'var(--green, #22c55e)' : isSelected ? 'var(--accent, #60a5fa)' : undefined
                      }}
                    >
                      <div style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        {isPinned && <span className="badge badge-green" style={{ fontSize: 9.5 }}>主路线</span>}
                        <span title={b.title} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {b.title}
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                        {b.ascendancyName} · {b.mainSkillName ?? '未识别主技能'} · {b.stages.length}阶段(非魔血{nonMbCount})
                      </div>
                      <div className="actions-row" style={{ marginTop: 6, gap: 4 }}>
                        <button
                          className={`btn btn-xs ${isSelected ? 'btn-primary' : ''}`}
                          onClick={() => handleSelectBench(b.id)}
                        >
                          {isSelected ? '当前选中' : '切此对标'}
                        </button>
                        {!isPinned && (
                          <button
                            className="btn btn-xs"
                            disabled={pinBusy}
                            onClick={() => void handlePinBenchmark(b)}
                          >
                            锁定为主路线
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="actions-row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
              <select
                className="select"
                style={{ flex: 1, minWidth: 180, fontSize: 11 }}
                value={selectedBenchId}
                onChange={(e) => handleSelectBench(e.target.value)}
              >
                {benchmarks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({b.ascendancyName} · {b.stages.length} 阶段)
                  </option>
                ))}
              </select>

              {activeBench && activeBench.stages.length > 0 && (
                <select
                  className="select"
                  style={{ flex: 1, minWidth: 180, fontSize: 11 }}
                  value={selectedItemSetId}
                  onChange={(e) => setSelectedItemSetId(e.target.value)}
                >
                  {activeBench.stages
                    .filter((s) => s.tier !== 'ag')
                    .map((s) => (
                      <option key={s.itemSetId} value={s.itemSetId}>
                        [{TIER_LABEL[s.tier] ?? s.tier}]{s.hasMageblood ? ' [含魔血]' : ''} {s.title}
                      </option>
                    ))}
                </select>
              )}

              <button
                className="btn btn-xs btn-primary"
                disabled={diffBusy || !selectedBenchId || !canCallServer}
                onClick={() => void handleRunDiff()}
              >
                {diffBusy ? '四维比对中...' : '开始四维对标'}
              </button>
              {activeBench && (
                <button
                  className="btn btn-xs"
                  disabled={pinBusy || !canCallServer}
                  onClick={() => void handlePinBenchmark(activeBench, selectedItemSetId)}
                  title="将当前选中的标杆与阶段锁定为本角色的主参考路线"
                >
                  {pinnedBenchmark?.benchmarkId === activeBench.id ? '更新锁定阶段' : '锁定此路线'}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            当前尚未入库本地 PoB 标杆文件（无需盲目拉库：先在下方评估备选 BD 值不值得换，确定切换后再「入库」对标即可）。
          </div>
        )}

        {/* 4-Dim Diff Output */}
        {diffReport && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="appraisal-box">
              <div className="card-header">
                <strong>
                  核心结论 · vs {diffReport.benchmark.itemSetTitle}
                  {diffReport.benchmark.hasMageblood && (
                    <span className="badge badge-yellow" style={{ marginLeft: 6, fontSize: 10 }}>含魔血顶配</span>
                  )}
                </strong>
                {canMessage && (
                  <button
                    className="btn btn-xs btn-primary"
                    onClick={() =>
                      onSendChat(
                        `我刚用参考系把「${snapshot.character.name}」跟标杆「${diffReport.benchmark.title} · ${diffReport.benchmark.itemSetTitle}」做了四维对标：\n` +
                          diffReport.highlights.map((h) => `- ${h}`).join('\n') +
                          `\n缺失关键天赋/专精：${diffReport.treeDiff.missingInPlayer
                            .slice(0, 6)
                            .map((n) => n.nameCn || n.nameEn)
                            .join('、')}` +
                          `\n请结合我当前预算和本地 PoB 引擎，帮我排一个最高性价比的改进顺序。`
                      )
                    }
                  >
                    让 Copilot 出改进方案
                  </button>
                )}
              </div>
              <ul className="evidence" style={{ marginTop: 4 }}>
                {diffReport.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>

            <div className="appraisal-box">
              <strong>① 装备槽位差异</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5 }}>
                {diffReport.gearDiff
                  .filter((g) => g.status !== 'both_empty')
                  .map((g) => (
                    <div
                      key={g.slot}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11,
                        borderBottom: '1px solid rgba(128,128,128,0.14)',
                        paddingBottom: 3
                      }}
                    >
                      <span>
                        <strong>{g.slotCn}</strong>：{g.note}
                      </span>
                      <span
                        className={`badge ${
                          g.status === 'match'
                            ? 'badge-green'
                            : g.status === 'missing_unique' || g.status === 'different_unique'
                              ? 'badge-red'
                              : 'badge-yellow'
                        }`}
                        style={{ fontSize: 9.5, flexShrink: 0 }}
                      >
                        {g.status === 'match'
                          ? '一致'
                          : g.status === 'missing_unique'
                            ? '缺暗金'
                            : g.status === 'different_unique'
                              ? '暗金不同'
                              : g.status === 'upgrade_rare'
                                ? '底材/黄装差'
                                : '多出'}
                      </span>
                    </div>
                  ))}
              </div>
            </div>

            <div className="appraisal-box">
              <strong>
                ② 技能 6L 与功能技差异（{diffReport.skillDiff.mainSkillPlayer ?? '?'} vs{' '}
                {diffReport.skillDiff.mainSkillTarget ?? '?'}）
              </strong>
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                标杆缺少辅石：{diffReport.skillDiff.missingSupports.join('、') || '无'}
                {diffReport.skillDiff.extraPlayerSupports.length > 0
                  ? ` ｜ 你改带：${diffReport.skillDiff.extraPlayerSupports.join('、')}`
                  : ''}
              </div>
              {diffReport.skillDiff.levelOrQualityGaps.length > 0 && (
                <div className="chips" style={{ marginTop: 4 }}>
                  {diffReport.skillDiff.levelOrQualityGaps.map((g) => (
                    <span key={g.gem} className="badge badge-yellow" style={{ fontSize: 10 }}>
                      {g.gem}: {g.player} → {g.target}
                    </span>
                  ))}
                </div>
              )}
              {diffReport.skillDiff.missingUtilityGems.length > 0 && (
                <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                  标杆多带功能技：{diffReport.skillDiff.missingUtilityGems.slice(0, 10).join('、')}
                </div>
              )}
            </div>

            <div className="appraisal-box">
              <strong>
                ③ 天赋树对比（重合度 {diffReport.treeDiff.overlapPct}% · 你 {diffReport.treeDiff.playerNodeCount} 点 vs 标杆{' '}
                {diffReport.treeDiff.targetNodeCount} 点）
              </strong>
              <div style={{ marginTop: 4 }}>
                <div className="muted" style={{ fontSize: 10.5 }}>标杆有 / 你未点的关键大点与专精：</div>
                <div className="chips" style={{ marginTop: 3 }}>
                  {diffReport.treeDiff.missingInPlayer.length === 0 ? (
                    <span className="badge badge-green" style={{ fontSize: 10 }}>关键大点全覆盖 ✓</span>
                  ) : (
                    diffReport.treeDiff.missingInPlayer.slice(0, 12).map((n) => (
                      <span key={n.id} className="badge badge-yellow" style={{ fontSize: 10 }} title={`#${n.id} ${n.nameEn ?? ''}`}>
                        {n.nameCn || n.nameEn || `#${n.id}`}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            {game === 'poe1' && (
              <div className="appraisal-box">
                <strong>
                  ④ 灵体对比（你 {diffReport.spectreDiff.playerSpectres.length} 只 vs 标杆{' '}
                  {diffReport.spectreDiff.targetSpectres.length} 只）
                </strong>
                <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                  标杆多带：{diffReport.spectreDiff.missingInPlayer.map((s) => s.split('/').pop()).join('、') || '无'}
                  {' ｜ '}
                  你多带：{diffReport.spectreDiff.extraInPlayer.map((s) => s.split('/').pop()).join('、') || '无'}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SECTION 2: Unified 4-Tab Candidate Explorer & Switch-Value Evaluator */}
      <div className="card">
        <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              🧭 备选 BD 探索与换线评估（先评值不值得换，确定切再入库）
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              按相关性从近到远切换来源：同升华 → 同职业（免重练）→ 赛季热门 → 手动贴攻略/想法
            </div>
          </div>
          {exploreTab !== 'manual' && (
            <div className="actions-row" style={{ gap: 6 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeHcSsf}
                  onChange={(e) => setIncludeHcSsf(e.target.checked)}
                />
                含 HC/SSF
              </label>
              <button className="btn btn-xs" disabled={metaLoading} onClick={() => void loadInitial(true)}>
                {metaLoading ? '刷新中...' : '刷新大盘'}
              </button>
            </div>
          )}
        </div>

        {/* 4 Parallel Source Tabs */}
        <div className="actions-row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
          <button
            className={`btn btn-xs ${exploreTab === 'ascendancy' ? 'btn-primary' : ''}`}
            onClick={() => setExploreTab('ascendancy')}
          >
            同升华{currentAscCn ? ` · ${currentAscCn}` : currentAsc ? ` · ${currentAsc}` : ''}
          </button>
          <button
            className={`btn btn-xs ${exploreTab === 'base_class' ? 'btn-primary' : ''}`}
            onClick={() => setExploreTab('base_class')}
          >
            同职业{currentFamily ? ` · ${currentFamily.baseCn}` : ''}
          </button>
          <button
            className={`btn btn-xs ${exploreTab === 'season_hot' ? 'btn-primary' : ''}`}
            onClick={() => setExploreTab('season_hot')}
          >
            本赛季热门
          </button>
          <button
            className={`btn btn-xs ${exploreTab === 'manual' ? 'btn-primary' : ''}`}
            onClick={() => setExploreTab('manual')}
          >
            手动 / 自定义来源
          </button>
        </div>

        {/* TAB 4: Manual / Custom Source (Parallel evaluation entry!) */}
        {exploreTab === 'manual' ? (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="muted" style={{ fontSize: 11.5 }}>
              看到 B站视频、Mobalytics/Maxroll 攻略、pobb.in 链接，或者脑子里冒出个新流派想法，直接丢进来先让 Copilot 算清楚「优势 + 硬伤 + 国服造价」，确认要切再拉取入库。
            </div>
            <input
              className="input"
              style={{ fontSize: 11.5 }}
              placeholder="备选 BD 名称或方向（如：暗影双持匕首旋风穿刺 / Fubgun 猎首物理弓）"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
            />
            <textarea
              className="input"
              rows={3}
              style={{ fontSize: 11, fontFamily: 'monospace' }}
              placeholder="可选：粘贴 Mobalytics / Maxroll / B站 / pobb.in 链接、PoB 导出码，或本机 .xml 路径（只填上方名字也能直接评估）"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
            />
            <div className="actions-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <span className="muted" style={{ fontSize: 10.5 }}>
                {canImportManualNow
                  ? '已识别为 pobb.in / PoB 码 / XML：可先评估，也可直接入库'
                  : '普通攻略链接或文字描述请先点右侧「评估换线性价比」'}
              </span>
              <div className="actions-row" style={{ gap: 6 }}>
                <button
                  className="btn btn-xs"
                  disabled={importBusy || !canImportManualNow || !canCallServer}
                  title="仅支持 pobb.in 链接、PoB 导出码或本机 .xml；建议确定切换参考系后再入库"
                  onClick={() => void handleImportManual()}
                >
                  {importBusy ? '拉取入库中...' : '确定切换 · 拉取入库'}
                </button>
                {canMessage && (
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={!manualTitle.trim() && !manualInput.trim()}
                    onClick={() =>
                      askEvaluateCandidate({
                        candidateTitle: manualTitle.trim() || manualInput.trim().slice(0, 60),
                        sourceLabel: '手动输入 / 外部攻略',
                        url: /^https?:\/\//i.test(manualInput.trim()) ? manualInput.trim() : null,
                        extraContext:
                          manualTitle.trim() && manualInput.trim() && !/^https?:\/\//i.test(manualInput.trim())
                            ? manualInput.trim().slice(0, 240)
                            : null
                      })
                    }
                  >
                    先让 Copilot 评估值不值得换
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* TABS 1-3: Filtered poe.ninja Snapshot + Online Guides with Evaluate-First CTA */
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* Base-class tab: sibling ascendancy quick switcher */}
            {exploreTab === 'base_class' && currentFamily && (
              <div className="appraisal-box" style={{ padding: '6px 8px' }}>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>
                  {currentFamily.baseCn}（{currentFamily.baseEn}）同职业升华（可洗升华切换，无需重练主线）：
                </div>
                <div className="actions-row" style={{ gap: 5, flexWrap: 'wrap' }}>
                  {currentFamily.ascendancies.map((a) => {
                    const isMine = a.en.toLowerCase() === currentAsc.toLowerCase();
                    const isPicked = a.en.toLowerCase() === selectedSiblingAsc.toLowerCase();
                    return (
                      <button
                        key={a.en}
                        className={`btn btn-xs ${isPicked ? 'btn-primary' : ''}`}
                        onClick={() => setSelectedSiblingAsc(a.en)}
                      >
                        {a.cn} ({a.en}){isMine ? ' · 当前' : ''}
                      </button>
                    );
                  })}
                </div>
                {siblingAscendancies.length === 0 && (
                  <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                    该职业暂无其他分支升华。
                  </div>
                )}
              </div>
            )}

            {/* Compact poe.ninja Ladder Snapshot filtered to active tab */}
            <div className="appraisal-box" style={{ padding: '6px 8px' }}>
              <div className="card-header" style={{ marginBottom: 4 }}>
                <strong style={{ fontSize: 11.5 }}>
                  📊 poe.ninja 天梯占比（
                  {exploreTab === 'ascendancy'
                    ? `仅看 ${currentAscCn || currentAsc || '当前升华'}`
                    : exploreTab === 'base_class'
                      ? `仅看 ${currentFamily?.baseCn || '同职业'} 全升华`
                      : '本赛季全职业 Top 热门'}
                  ）
                </strong>
                <span className="muted" style={{ fontSize: 10.5 }}>
                  点任意条目直接评估换线性价比
                </span>
              </div>

              {visibleOverviews.length === 0 ? (
                <div className="muted" style={{ fontSize: 11 }}>
                  {metaLoading ? '正在拉取 poe.ninja 公开大盘...' : '暂无大盘数据'}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {visibleOverviews.map((ov) => {
                    const filtered = filterStatsForTab(ov.statistics);
                    return (
                      <div key={ov.leagueUrl}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, marginBottom: 4 }}>
                          <span className="muted">
                            {ov.leagueName}{' '}
                            {ov.hardcore && <span className="badge badge-red" style={{ fontSize: 9 }}>HC</span>}
                          </span>
                          <span className="muted">
                            样本 {ov.totalBuilds.toLocaleString()} 人 {ov.fromCache ? '· 缓存' : '· 实时'}
                          </span>
                        </div>
                        {filtered.length === 0 ? (
                          <div className="muted" style={{ fontSize: 10.5 }}>
                            {exploreTab === 'ascendancy'
                              ? `${currentAscCn || currentAsc} 暂未进入该榜 Top 10（可切「同职业」或「本赛季热门」查看）`
                              : '该区暂无匹配条目'}
                          </div>
                        ) : (
                          <div className="chips" style={{ gap: 5 }}>
                            {filtered.map((s, idx) => {
                              const ascCn = getAscCnName(game, s.ascendancy);
                              const isMine = s.ascendancy.toLowerCase() === currentAsc.toLowerCase();
                              const label = `${ascCn ? `${ascCn}(${s.ascendancy})` : s.ascendancy}${s.skill ? ` · ${s.skill}` : ''}`;
                              return (
                                <button
                                  key={`${s.ascendancy}-${s.skill ?? idx}`}
                                  type="button"
                                  className={`badge ${isMine ? 'badge-green' : 'badge-info'}`}
                                  style={{
                                    fontSize: 10.5,
                                    cursor: canMessage ? 'pointer' : 'default',
                                    border: '1px solid transparent'
                                  }}
                                  title={canMessage ? `点击让 Copilot 评估「${label}」值不值得换` : label}
                                  disabled={!canMessage}
                                  onClick={() =>
                                    askEvaluateCandidate({
                                      candidateTitle: label,
                                      sourceLabel: `poe.ninja ${ov.leagueName} 天梯（占比 ${s.percentage}%）`,
                                      ascendancy: s.ascendancy
                                    })
                                  }
                                >
                                  {label} {s.percentage}%{s.trend > 0 ? ' ↑' : s.trend < 0 ? ' ↓' : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Online Popular Build Guides filtered to active tab */}
            <div>
              <div className="actions-row" style={{ gap: 5, flexWrap: 'wrap', marginBottom: 6 }}>
                {(
                  [
                    ['', '全部'],
                    ['league_start', '开荒向'],
                    ['sleeper', '冷门黑马'],
                    ['boss_killer', '攻坚'],
                    ['hc_tank', '硬核肉盾']
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key || 'all'}
                    type="button"
                    className={`btn btn-xs ${discoverPreset === key ? 'btn-primary' : ''}`}
                    onClick={() => setDiscoverPreset(key)}
                  >
                    {label}
                  </button>
                ))}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, marginLeft: 4, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={excludeChase}
                    onChange={(e) => setExcludeChase(e.target.checked)}
                  />
                  排除法血/猎首/镜子
                </label>
              </div>
              <div className="actions-row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 160, fontSize: 11 }}
                  placeholder={
                    exploreTab === 'ascendancy'
                      ? `在「${currentAscCn || currentAsc}」里筛技能（支持 !排除，如 Spark !Mageblood）`
                      : exploreTab === 'base_class'
                        ? `在「${selectedSiblingAsc || currentFamily?.baseEn}」里筛技能（支持 !排除）`
                        : '按技能关键词搜全赛季热门（支持 !排除，如 Spark !Mageblood）'
                  }
                  value={skillFilter}
                  onChange={(e) => setSkillFilter(e.target.value)}
                />
                <button
                  className="btn btn-xs"
                  disabled={discoverBusy || !canCallServer}
                  onClick={() => void fetchGuides(activeDiscoverQueryAsc, skillFilter, discoverCacheKey)}
                >
                  {discoverBusy ? '检索中...' : '刷新候选列表'}
                </button>
              </div>

              {discoverBusy && activeGuides.length === 0 ? (
                <div className="muted" style={{ fontSize: 11 }}>
                  正在检索当季候选攻略...
                </div>
              ) : activeGuides.length === 0 ? (
                <div className="muted" style={{ fontSize: 11 }}>
                  在线攻略库暂未收录「{activeDiscoverQueryAsc || '该筛选条件'}」的单独榜单；可直接点上方天梯徽章评估，或切到「手动 / 自定义来源」贴你想看的攻略链接。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {activeGuides.slice(0, 8).map((g, idx) => (
                    <div
                      key={`${g.pobbInUrl ?? g.title}-${idx}`}
                      className="appraisal-box"
                      style={{
                        padding: '6px 8px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {g.version && (
                            <span className="badge badge-info" style={{ marginRight: 5, fontSize: 9.5 }}>
                              {g.version}
                            </span>
                          )}
                          {g.author && <span style={{ marginRight: 6 }}>{g.author}</span>}
                          {g.popularity && <span className="muted" style={{ fontSize: 10.5 }}>({g.popularity})</span>}
                        </div>
                        <div
                          className="muted"
                          style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={g.title}
                        >
                          {g.title}
                        </div>
                      </div>
                      <div className="actions-row" style={{ gap: 5, flexShrink: 0 }}>
                        {canMessage && (
                          <button
                            className="btn btn-xs btn-primary"
                            onClick={() =>
                              askEvaluateCandidate({
                                candidateTitle: `${g.author ? `${g.author} · ` : ''}${g.title}`,
                                sourceLabel:
                                  exploreTab === 'ascendancy'
                                    ? '同升华热门方案'
                                    : exploreTab === 'base_class'
                                      ? '同职业其他升华方案'
                                      : '本赛季全职业热门方案',
                                ascendancy: g.ascendancy ?? activeDiscoverQueryAsc,
                                url: g.pobbInUrl ?? g.guideUrl ?? null
                              })
                            }
                          >
                            评估换线性价比
                          </button>
                        )}
                        {g.pobbInUrl && (
                          <button
                            className="btn btn-xs"
                            disabled={importBusy || !canCallServer}
                            title="确定要切换这套作新参考系对标时再点此拉取入库"
                            onClick={() => void handleImportGuide(g)}
                          >
                            入库
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
