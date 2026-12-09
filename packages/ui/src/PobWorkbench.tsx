import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getSupplementCapabilities,
  type CharacterSnapshot,
  type GameId,
  type PobAgGearEntry,
  type PobCalcDelta,
  type PobCalcSnapshotSummary,
  type PobCatalogPayload,
  type PobCharacterSupplement,
  type PobItemDiffResult,
  type PobModSimulateResult,
  type PobSpectreEntry,
  type PobTreeScanCacheEntry,
  type PobTreeScanSortBy,
  type PobVisceraEntry,
  type PobVisceraSlot,
  type SupplementModuleId,
  type PassiveTreeMapPayload
} from '@poe-copilot/core';
import { PassiveTreeView, type PassiveTreeFocus } from './PassiveTreeView';

const POB_SLOT_TO_CN: Record<string, { label: string; snapSlot?: string }> = {
  'Weapon 1': { label: '主手武器', snapSlot: 'Weapon' },
  'Weapon 2': { label: '副手 / 盾牌', snapSlot: 'Offhand' },
  'Weapon 1 Swap': { label: '副手切换·主手', snapSlot: 'Weapon2' },
  'Weapon 2 Swap': { label: '副手切换·副手', snapSlot: 'Offhand2' },
  Helmet: { label: '头盔', snapSlot: 'Helm' },
  'Body Armour': { label: '胸甲', snapSlot: 'BodyArmour' },
  Gloves: { label: '手套', snapSlot: 'Gloves' },
  Boots: { label: '鞋子', snapSlot: 'Boots' },
  Amulet: { label: '项链', snapSlot: 'Amulet' },
  Belt: { label: '腰带', snapSlot: 'Belt' },
  'Ring 1': { label: '左戒', snapSlot: 'Ring' },
  'Ring 2': { label: '右戒', snapSlot: 'Ring2' },
  'Flask 1': { label: '药剂 1' },
  'Flask 2': { label: '药剂 2' },
  'Flask 3': { label: '药剂 3' },
  'Flask 4': { label: '药剂 4' },
  'Flask 5': { label: '药剂 5' },
  'Belt Abyssal Socket 1': { label: '腰带深渊孔 1' },
  'Belt Abyssal Socket 2': { label: '腰带深渊孔 2' }
};

const AG_SLOTS: Array<{ slot: 'Body Armour' | 'Weapon 1' | 'Helmet' | 'Gloves' | 'Boots' | 'Weapon 2'; label: string }> = [
  { slot: 'Body Armour', label: '胸甲' },
  { slot: 'Weapon 1', label: '武器' },
  { slot: 'Helmet', label: '头盔' },
  { slot: 'Gloves', label: '手套' },
  { slot: 'Boots', label: '鞋子' },
  { slot: 'Weapon 2', label: '副手' }
];

const VISCERA_SLOTS: Array<{ slot: PobVisceraSlot; label: string; cnKeywords: string[] }> = [
  { slot: 'Head', label: '头部', cnKeywords: ['头部', 'Head'] },
  { slot: 'Torso', label: '躯干', cnKeywords: ['躯干', 'Torso'] },
  { slot: 'Upper Limb', label: '上肢', cnKeywords: ['上肢', '上臂', 'Upper Limb'] },
  { slot: 'Lower Limb', label: '下肢', cnKeywords: ['下肢', 'Lower Limb'] }
];

const CN_LABEL_TO_VISCERA_SLOT: Record<string, PobVisceraSlot> = {
  头部: 'Head',
  Head: 'Head',
  躯干: 'Torso',
  Torso: 'Torso',
  上肢: 'Upper Limb',
  上臂: 'Upper Limb',
  'Upper Limb': 'Upper Limb',
  下肢: 'Lower Limb',
  'Lower Limb': 'Lower Limb'
};

function parseGraftOrMercList(raw: Array<string | PobVisceraEntry> | undefined): {
  viscera: PobVisceraEntry[];
  extraNotes: string[];
} {
  const bySlot = new Map<PobVisceraSlot, PobVisceraEntry>();
  const extraNotes: string[] = [];
  for (const item of raw ?? []) {
    if (typeof item === 'string') {
      const m = item.match(/^\[(头部|躯干|上肢|上臂|下肢|Head|Torso|Upper Limb|Lower Limb)\]\s*(.+?)(?:\s*\(iLvl\s*(\d+)\))?(?:\s*[:：]\s*(.+))?$/);
      if (m) {
        const slot = CN_LABEL_TO_VISCERA_SLOT[m[1]];
        if (slot) {
          bySlot.set(slot, {
            slot,
            name: m[2].trim(),
            ...(m[3] ? { ilvl: Number(m[3]) } : {}),
            ...(m[4] ? { modSummary: m[4].trim() } : {})
          });
          continue;
        }
      }
      if (item.trim()) extraNotes.push(item.trim());
    } else if (item && typeof item === 'object' && item.slot) {
      bySlot.set(item.slot, {
        slot: item.slot,
        name: item.name || '自定义脏器',
        ...(item.ilvl != null ? { ilvl: item.ilvl } : {}),
        ...(item.modSummary ? { modSummary: item.modSummary } : {}),
        ...(item.rawText ? { rawText: item.rawText } : {})
      });
    }
  }
  return {
    viscera: VISCERA_SLOTS.map((s) => bySlot.get(s.slot)).filter((x): x is PobVisceraEntry => Boolean(x)),
    extraNotes
  };
}

function parseCnVisceraClipboard(
  text: string,
  fallbackSlot: PobVisceraSlot
): { slot: PobVisceraSlot; name: string; ilvl: number | null; modSummary: string | null } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let slot: PobVisceraSlot = fallbackSlot;
  let name = '';
  let ilvl: number | null = null;
  const modLines: string[] = [];
  let inImplicit = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('物品类别:') || line.startsWith('Item Class:')) {
      const next = lines[i + 1];
      if (next && !next.startsWith('---')) {
        name = next.replace(/\[[^\]]+\]\s*$/, '').trim();
      }
      continue;
    }
    if (CN_LABEL_TO_VISCERA_SLOT[line]) {
      slot = CN_LABEL_TO_VISCERA_SLOT[line];
      continue;
    }
    const ilvlMatch = line.match(/^(?:物品等级|Item Level)\s*[:：]\s*(\d+)/);
    if (ilvlMatch) {
      ilvl = Number(ilvlMatch[1]);
      continue;
    }
    if (line.includes('基底词缀') || line.includes('传奇词缀')) {
      inImplicit = true;
      continue;
    }
    if (line.startsWith('---')) {
      inImplicit = false;
      continue;
    }
    if (inImplicit && !line.startsWith('（') && !line.startsWith('(')) {
      const cleaned = line
        .replace(/^(?:\[[^\]]+\]\s*)+/, '')
        .replace(/\s*\[[^\]]+\]\s*$/g, '')
        .trim();
      if (cleaned) modLines.push(cleaned);
    }
  }

  if (!name && lines[0] && !lines[0].startsWith('---')) {
    name = lines[0].replace(/\[[^\]]+\]\s*$/, '').trim();
  }

  return {
    slot,
    name: name || '自定义脏器',
    ilvl,
    modSummary: modLines.length > 0 ? modLines.join('；') : null
  };
}

function inferPobModFromCnViscera(modSummary?: string | null): string | null {
  if (!modSummary) return null;
  const maxRes = modSummary.match(/\+(\d+)%\s*元素抗性上限/);
  if (maxRes) return `+${maxRes[1]}% to all maximum Elemental Resistances`;
  const maxSpec = modSummary.match(/\+(\d+)\s*最大灵体数量/);
  if (maxSpec) return `+${maxSpec[1]} to maximum number of Spectres`;
  const zombieRegen = modSummary.match(/每个复苏的魔卫使你每秒再生\s*([\d.]+)(?:\([^)]*\))?%\s*生命/);
  if (zombieRegen) return `Regenerate ${zombieRegen[1]}% of Life per second for each Raised Zombie`;
  const fasterAilment = modSummary.match(/召唤生物施加的伤害性异常状态生效速度加快\s*(\d+)(?:\([^)]*\))?%/);
  if (fasterAilment) return `Damaging Ailments inflicted by Minions deal damage ${fasterAilment[1]}% Faster`;
  return null;
}

function formatPobSlotCn(
  slotName: string,
  baseName: string,
  snapshot: CharacterSnapshot
): string {
  const mapped = POB_SLOT_TO_CN[slotName];
  if (mapped) {
    if (mapped.snapSlot) {
      const eq = snapshot.equipment.find((e) => e.slot === mapped.snapSlot);
      if (eq) {
        const display = eq.name ? `${eq.name}（${eq.typeLine}）` : eq.typeLine;
        return `${mapped.label} · ${display}`;
      }
    }
    return `${mapped.label} · ${baseName}`;
  }
  const jewelMatch = slotName.match(/^Jewel\s+(\d+)$/);
  if (jewelMatch) {
    return `天赋树珠宝 #${jewelMatch[1]} (${baseName})`;
  }
  return `${slotName} (${baseName})`;
}

interface PobWorkbenchProps {
  /** 'all' keeps the historic single-panel layout; 'supplements' renders only the
   * character supplement editor (character tab); 'calc' renders only the simulated
   * calculation / export / tree-scan sections (diagnostics tab). */
  mode?: 'all' | 'supplements' | 'calc';
  game: GameId;
  snapshot: CharacterSnapshot;
  pobCalc: PobCalcSnapshotSummary | null;
  supplement: PobCharacterSupplement | null | undefined;
  treeScan: PobTreeScanCacheEntry | null;
  defaultTreeSortBy: PobTreeScanSortBy;
  canCallServer: boolean;
  canMessage: boolean;
  pobExportBusy: boolean;
  onExportPob: () => void;
  onSaveSupplement: (payload: {
    spectres: PobSpectreEntry[];
    animateGuardian: PobAgGearEntry[];
    graftOrMerc: Array<string | PobVisceraEntry>;
    customMods: string[];
    weaponSetNotes?: string;
    spiritNotes?: string;
  }) => Promise<void>;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onSendChat: (text: string) => void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

export function PobWorkbench(props: PobWorkbenchProps) {
  const {
    mode = 'all',
    game,
    snapshot,
    pobCalc,
    supplement,
    treeScan: initialTreeScan,
    defaultTreeSortBy,
    canCallServer,
    canMessage,
    pobExportBusy,
    onExportPob,
    onSaveSupplement,
    onCallServer,
    onSendChat,
    onToast,
    onError
  } = props;
  const showSupplements = mode !== 'calc';
  const showCalc = mode !== 'supplements';

  // Catalog loaded lazily from PoB1 Data/Spectres.lua + verified AG presets
  const [catalog, setCatalog] = useState<PobCatalogPayload | null>(null);
  const [spectreQuery, setSpectreQuery] = useState('');
  const [selectedSpectreId, setSelectedSpectreId] = useState('');
  const [spectreFeedback, setSpectreFeedback] = useState<string | null>(null);
  const knownSpectresRef = useRef<
    Map<string, { cnName?: string | null; enName: string; buffNote?: string | null }>
  >(new Map());

  // Structured supplement state
  const [suppOpen, setSuppOpen] = useState(mode === 'supplements');
  const [spectres, setSpectres] = useState<PobSpectreEntry[]>([]);
  const [agGear, setAgGear] = useState<PobAgGearEntry[]>([]);
  const [editingAgSlot, setEditingAgSlot] = useState<string | null>(null);
  const [viscera, setViscera] = useState<PobVisceraEntry[]>([]);
  const [editingVisceraSlot, setEditingVisceraSlot] = useState<PobVisceraSlot | null>(null);
  const [extraGraftNotes, setExtraGraftNotes] = useState<string[]>([]);
  const [weaponSetNotes, setWeaponSetNotes] = useState('');
  const [spiritNotes, setSpiritNotes] = useState('');
  const [customModsText, setCustomModsText] = useState('');
  const [savingSupp, setSavingSupp] = useState(false);
  // Passive tree mini-map: geometry comes from character-mcp (local PoB TreeData).
  // Keyed by game+snapshot so switching character/game never shows the previous tree;
  // a small cache makes switching back instant.
  const [passiveMap, setPassiveMap] = useState<PassiveTreeMapPayload | null>(null);
  const [treeFocus, setTreeFocus] = useState<PassiveTreeFocus | null>(null);
  const passiveMapKeyRef = useRef<string>('');
  const passiveMapCacheRef = useRef<Map<string, PassiveTreeMapPayload>>(new Map());

  const caps = useMemo(
    () => getSupplementCapabilities(game, snapshot.character.league),
    [game, snapshot.character.league]
  );

  const sectionIndex = useMemo(() => {
    const map = new Map<SupplementModuleId, string>();
    const circled = ['①', '②', '③', '④', '⑤', '⑥'];
    caps.activeModules.forEach((id, i) => {
      map.set(id, circled[i] ?? `${i + 1}.`);
    });
    return map;
  }, [caps.activeModules]);

  // Tree geometry is only needed by the diagnostics workbench: the character-tab
  // instance must not pay for a 5k-node download it never draws.
  useEffect(() => {
    if (mode !== 'calc' || !pobCalc || !canCallServer) return;
    const key = game + ':' + snapshot.snapshotId;
    if (passiveMapKeyRef.current === key) return;
    const cached = passiveMapCacheRef.current.get(key);
    if (cached) {
      passiveMapKeyRef.current = key;
      setPassiveMap(cached);
      setTreeFocus(null);
      return;
    }
    let cancelled = false;
    setPassiveMap(null);
    onCallServer<PassiveTreeMapPayload>('app_passive_tree_map', { game, snapshot: snapshot.snapshotId })
      .then((map) => {
        if (cancelled) return;
        passiveMapKeyRef.current = key;
        passiveMapCacheRef.current.set(key, map);
        setPassiveMap(map);
        setTreeFocus(null);
      })
      .catch(() => {
        /* tree visualisation is optional; diagnostics still work without it */
      });
    return () => {
      cancelled = true;
    };
  }, [mode, pobCalc, canCallServer, game, snapshot.snapshotId, onCallServer]);

  const spectresRef = useRef<PobSpectreEntry[]>(spectres);
  spectresRef.current = spectres;

  // PoB Simulator state
  const [simMode, setSimMode] = useState<'mod' | 'item'>('mod');
  const [simSlot, setSimSlot] = useState('Ring 1');
  const [simModsInput, setSimModsInput] = useState('+15% to Chaos Resistance');
  const [simItemText, setSimItemText] = useState('');
  const [simBusy, setSimBusy] = useState(false);
  const [simOutput, setSimOutput] = useState<{
    title: string;
    calcMs: number;
    delta: PobCalcDelta;
    afterRes: { fire: number; cold: number; lightning: number; chaos: number };
  } | null>(null);

  // PoB Passive Tree Optimizer state
  const [treeScanEntry, setTreeScanEntry] = useState<PobTreeScanCacheEntry | null>(initialTreeScan);
  const [treeSortBy, setTreeSortBy] = useState<PobTreeScanSortBy>(initialTreeScan?.sortBy ?? defaultTreeSortBy);
  const [treeMaxDist, setTreeMaxDist] = useState<number>(initialTreeScan?.maxDist ?? 4);
  const [treeViewTab, setTreeViewTab] = useState<'add' | 'refund' | 'extra'>('add');
  const [treeBusy, setTreeBusy] = useState(false);

  useEffect(() => {
    setTreeScanEntry(initialTreeScan);
    if (initialTreeScan) {
      setTreeSortBy(initialTreeScan.sortBy);
      setTreeMaxDist(initialTreeScan.maxDist);
    } else {
      setTreeSortBy(defaultTreeSortBy);
    }
  }, [initialTreeScan, defaultTreeSortBy, snapshot.snapshotId]);

  const handleRunTreeScan = async (nextSort?: PobTreeScanSortBy, nextDist?: number) => {
    if (!pobCalc) return;
    const useSort = nextSort ?? treeSortBy;
    const useDist = nextDist ?? treeMaxDist;
    setTreeBusy(true);
    try {
      const entry = await onCallServer<PobTreeScanCacheEntry>('app_pob_scan_tree', {
        game,
        snapshotId: snapshot.snapshotId,
        xmlPath: pobCalc.xmlPath ?? undefined,
        sortBy: useSort,
        maxDist: useDist,
        topK: 10
      });
      setTreeScanEntry(entry);
      onToast(`天赋路线扫描完成（${entry.scan.calcMs}ms · 评估 ${entry.scan.treeMeta.evaluatedCount} 项）`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTreeBusy(false);
    }
  };

  // Sync from incoming supplement
  useEffect(() => {
    setSpectres(supplement?.entities?.spectres ?? []);
    setAgGear(supplement?.entities?.animateGuardian ?? []);
    const parsedGrafts = parseGraftOrMercList(supplement?.entities?.graftOrMerc);
    setViscera(parsedGrafts.viscera);
    setExtraGraftNotes(parsedGrafts.extraNotes);
    setWeaponSetNotes(supplement?.entities?.weaponSetNotes ?? '');
    setSpiritNotes(supplement?.entities?.spiritNotes ?? '');
    setCustomModsText((supplement?.customMods ?? []).join('\n'));
  }, [supplement, snapshot.character.name]);

  // Load verified PoB catalog (game-aware: PoE1 Spectres/AG/presets vs PoE2 presets)
  useEffect(() => {
    if (!canCallServer) return;
    let active = true;
    const timer = setTimeout(() => {
      void onCallServer<PobCatalogPayload>('app_get_pob_catalog', {
        game,
        query: game === 'poe1' ? spectreQuery.trim() || undefined : undefined,
        limit: 80
      })
        .then((res) => {
          if (!active) return;
          for (const s of res.spectres) {
            knownSpectresRef.current.set(s.id, s);
          }
          setCatalog(res);
          const addedIds = new Set(spectresRef.current.map((x) => x.id));
          setSelectedSpectreId((prev) => {
            if (prev && res.spectres.some((s) => s.id === prev) && !addedIds.has(prev)) {
              return prev;
            }
            const firstUnadded = res.spectres.find((s) => !addedIds.has(s.id));
            return firstUnadded?.id ?? res.spectres[0]?.id ?? '';
          });
        })
        .catch(() => {
          // ignore non-critical catalog load error
        });
    }, game === 'poe1' && spectreQuery ? 160 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [canCallServer, game, spectreQuery, onCallServer]);

  // Order slots: main gear first, then flasks, then jewels
  const orderedSlots = useMemo(() => {
    if (!pobCalc) return [];
    const priority = [
      'Weapon 1', 'Weapon 2', 'Helmet', 'Body Armour', 'Gloves', 'Boots',
      'Amulet', 'Belt', 'Ring 1', 'Ring 2',
      'Belt Abyssal Socket 1', 'Belt Abyssal Socket 2',
      'Flask 1', 'Flask 2', 'Flask 3', 'Flask 4', 'Flask 5'
    ];
    return [...pobCalc.equippedSlots].sort((a, b) => {
      const ia = priority.indexOf(a.slotName);
      const ib = priority.indexOf(b.slotName);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      return a.slotName.localeCompare(b.slotName);
    });
  }, [pobCalc]);

  const isDirty = useMemo(() => {
    const savedSpecIds = (supplement?.entities?.spectres ?? []).map((x) => x.id).join('|');
    const curSpecIds = spectres.map((x) => x.id).join('|');
    if (savedSpecIds !== curSpecIds) return true;
    const savedAg = JSON.stringify(supplement?.entities?.animateGuardian ?? []);
    const curAg = JSON.stringify(agGear);
    if (savedAg !== curAg) return true;
    const savedParsed = parseGraftOrMercList(supplement?.entities?.graftOrMerc);
    if (JSON.stringify(savedParsed.viscera) !== JSON.stringify(viscera)) return true;
    if ((supplement?.entities?.weaponSetNotes ?? '').trim() !== weaponSetNotes.trim()) return true;
    if ((supplement?.entities?.spiritNotes ?? '').trim() !== spiritNotes.trim()) return true;
    const savedMods = (supplement?.customMods ?? []).join('\n').trim();
    if (savedMods !== customModsText.trim()) return true;
    return false;
  }, [supplement, spectres, agGear, viscera, weaponSetNotes, spiritNotes, customModsText]);

  const addedSpectreIds = useMemo(() => new Set(spectres.map((s) => s.id)), [spectres]);

  const handleAddSpectre = () => {
    const targetId = selectedSpectreId || catalog?.spectres.find((s) => !addedSpectreIds.has(s.id))?.id || '';
    if (!targetId) {
      setSpectreFeedback('当前没有可选灵体，请清空或修改搜索词');
      return;
    }
    if (spectres.length >= 10) {
      setSpectreFeedback('已达到 PoB 灵体上限（10 个）');
      onToast('已达到 PoB 灵体上限（10 个）');
      return;
    }
    if (addedSpectreIds.has(targetId)) {
      const meta = knownSpectresRef.current.get(targetId);
      const name = meta?.cnName || meta?.enName || targetId;
      setSpectreFeedback(`「${name}」已在清单中（无需重复添加）；请换搜其他灵体或直接点右上角「保存配置」`);
      onToast(`「${name}」已在清单中`);
      return;
    }
    const meta = knownSpectresRef.current.get(targetId);
    const label = meta?.cnName ? `${meta.cnName} (${meta.enName})` : meta?.enName ?? null;
    const nextList = [...spectres, { id: targetId, name: label }];
    setSpectres(nextList);
    const nextAdded = new Set(nextList.map((x) => x.id));
    const nextUnadded = (catalog?.spectres ?? []).find((s) => !nextAdded.has(s.id));
    if (nextUnadded) {
      setSelectedSpectreId(nextUnadded.id);
    } else if (spectreQuery.trim()) {
      setSpectreQuery('');
    }
    setSpectreFeedback(`已添加「${meta?.cnName || meta?.enName || targetId}」（共 ${nextList.length} 个，记得点「保存配置」写入 character-mcp）`);
  };

  const handleSelectAgPreset = (slot: string, presetId: string) => {
    if (!presetId) {
      setAgGear((prev) => prev.filter((x) => x.slot !== slot));
      return;
    }
    const preset = catalog?.agPresets.find((p) => p.id === presetId);
    if (!preset) return;
    setAgGear((prev) => {
      const next = prev.filter((x) => x.slot !== slot);
      next.push({
        slot,
        name: `${preset.cnName} (${preset.enName})`,
        itemText: preset.itemText
      });
      return next;
    });
  };

  const handleUpdateAgItemText = (slot: string, text: string) => {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const guessedName = lines[1] && !lines[1].startsWith('Rarity:') ? lines[1] : undefined;
    setAgGear((prev) => {
      const existing = prev.find((x) => x.slot === slot);
      if (!text.trim()) {
        return prev.filter((x) => x.slot !== slot);
      }
      const next = prev.filter((x) => x.slot !== slot);
      next.push({
        slot,
        name: existing?.name || guessedName || '自定义装备',
        itemText: text
      });
      return next;
    });
  };

  const handleUpdateVisceraField = (
    slot: PobVisceraSlot,
    patch: Partial<Pick<PobVisceraEntry, 'name' | 'modSummary' | 'ilvl'>>
  ) => {
    setViscera((prev) => {
      const existing = prev.find((x) => x.slot === slot);
      const nextItem: PobVisceraEntry = {
        slot,
        name: patch.name !== undefined ? patch.name : (existing?.name ?? ''),
        ...(patch.ilvl !== undefined ? (patch.ilvl != null ? { ilvl: patch.ilvl } : {}) : existing?.ilvl != null ? { ilvl: existing.ilvl } : {}),
        ...(patch.modSummary !== undefined
          ? patch.modSummary
            ? { modSummary: patch.modSummary }
            : {}
          : existing?.modSummary
            ? { modSummary: existing.modSummary }
            : {}),
        ...(existing?.rawText ? { rawText: existing.rawText } : {})
      };
      const others = prev.filter((x) => x.slot !== slot);
      if (!nextItem.name.trim() && !nextItem.modSummary?.trim() && !nextItem.rawText?.trim()) {
        return others;
      }
      return [...others, nextItem];
    });
  };

  const handleUpdateVisceraRawText = (slot: PobVisceraSlot, text: string) => {
    if (!text.trim()) {
      setViscera((prev) => prev.filter((x) => x.slot !== slot));
      return;
    }
    const parsed = parseCnVisceraClipboard(text, slot);
    setViscera((prev) => {
      const others = prev.filter((x) => x.slot !== slot);
      return [
        ...others,
        {
          slot,
          name: parsed.name,
          ...(parsed.ilvl != null ? { ilvl: parsed.ilvl } : {}),
          ...(parsed.modSummary ? { modSummary: parsed.modSummary } : {}),
          rawText: text.trim()
        }
      ];
    });
  };

  const handleSave = async () => {
    setSavingSupp(true);
    try {
      const orderedViscera = VISCERA_SLOTS.map((s) => viscera.find((v) => v.slot === s.slot)).filter(
        (x): x is PobVisceraEntry => Boolean(x && (x.name.trim() || x.modSummary?.trim() || x.rawText?.trim()))
      );
      await onSaveSupplement({
        spectres,
        animateGuardian: agGear,
        graftOrMerc: [...orderedViscera, ...extraGraftNotes],
        customMods: customModsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        ...(caps.modules.weaponSetSpirit.enabled
          ? {
              weaponSetNotes: weaponSetNotes.trim(),
              spiritNotes: spiritNotes.trim()
            }
          : {})
      });
      setSpectreFeedback(null);
    } finally {
      setSavingSupp(false);
    }
  };

  const handleRunSim = async () => {
    if (!pobCalc) return;
    setSimBusy(true);
    try {
      const xmlPath = pobCalc.xmlPath ?? undefined;
      if (simMode === 'mod') {
        const mods = simModsInput.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (mods.length === 0) throw new Error('请先点击下方中文快捷词缀，或输入英文 PoB 词缀');
        const res = await onCallServer<PobModSimulateResult>('app_pob_simulate_mod', {
          game,
          xmlPath,
          slotName: simSlot,
          addMods: mods
        });
        const cnSlot = formatPobSlotCn(res.slotName, res.originalItem.baseName, snapshot);
        setSimOutput({
          title: `加词缀测试 · ${cnSlot}`,
          calcMs: res.calcMs,
          delta: res.delta,
          afterRes: res.after.resistances
        });
      } else {
        if (!simItemText.trim()) throw new Error('请粘贴候选装备的完整英文 PoB 文本');
        const res = await onCallServer<PobItemDiffResult>('app_pob_diff_item', {
          game,
          xmlPath,
          slotName: simSlot || undefined,
          itemText: simItemText.trim()
        });
        const cnSlot = formatPobSlotCn(res.slotName, res.replacedItem?.baseName ?? '', snapshot);
        setSimOutput({
          title: `整件换装测试 · ${cnSlot} → ${res.candidateItem.name}`,
          calcMs: res.calcMs,
          delta: res.delta,
          afterRes: res.after.resistances
        });
      }
      onToast('PoB 实时模拟完成');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSimBusy(false);
    }
  };

  const appendQuickMod = (line: string) => {
    setSimModsInput((prev) => {
      const existing = prev.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (existing.includes(line)) return prev;
      return [...existing, line].join('\n');
    });
  };

  const appendCombatPreset = (lines: string[]) => {
    setCustomModsText((prev) => {
      const existing = prev.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const merged = [...existing];
      for (const l of lines) {
        if (!merged.includes(l)) merged.push(l);
      }
      return merged.join('\n');
    });
  };

  const agCountWithMods = agGear.filter((a) => Boolean(a.itemText)).length;
  const customModCount = customModsText.split(/\r?\n/).filter((s) => s.trim()).length;
  const summaryParts: string[] = [];
  if (caps.modules.spectres.enabled) summaryParts.push(`灵体 ${spectres.length}`);
  if (caps.modules.animateGuardian.enabled) {
    summaryParts.push(`守卫 ${agGear.length}${agCountWithMods > 0 ? `（含完整词缀 ${agCountWithMods} 件）` : ''}`);
  }
  if (caps.modules.wickermanViscera.enabled) summaryParts.push(`柳条人 ${viscera.length}/4`);
  if (caps.modules.weaponSetSpirit.enabled) {
    const filledNotes = [weaponSetNotes.trim(), spiritNotes.trim()].filter(Boolean).length;
    summaryParts.push(`武器组/精魂备注 ${filledNotes}/2`);
  }
  summaryParts.push(`自定义词缀 ${customModCount}`);

  return (
    <>
      {showSupplements && (
        <>
          {/* 1. Always-visible Structured Character Supplement Card (Game + League Capability Driven) */}
          <div className="card">
        <div className="card-header">
          <div>
            <div className="section-title" style={{ marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>{caps.cardTitle}</span>
              <span className="badge badge-info" style={{ fontSize: 10 }}>
                {game.toUpperCase()}{snapshot.character.league ? ` · ${snapshot.character.league}` : ''}
              </span>
              {isDirty ? (
                <span className="badge" style={{ background: 'rgba(217, 119, 6, 0.18)', color: '#d97706', border: '1px solid #d97706', fontSize: 10 }}>
                  ● 有未保存修改
                </span>
              ) : supplement?.updatedAt ? (
                <span className="badge badge-green" style={{ fontSize: 10 }}>
                  已同步 character-mcp ✓
                </span>
              ) : null}
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              持久存于 poe-character-mcp 侧表，抓新快照不覆盖 · 当前：{summaryParts.join(' / ')}
            </div>
          </div>
          <div className="actions-row" style={{ gap: 6 }}>
            {(suppOpen || isDirty) && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={savingSupp || !canCallServer}
                onClick={handleSave}
              >
                {savingSupp ? '保存中...' : isDirty ? '保存配置 (character-mcp) *' : '保存配置'}
              </button>
            )}
            <button
              className={`btn btn-xs ${suppOpen ? '' : 'btn-primary'}`}
              onClick={() => setSuppOpen((v) => !v)}
            >
              {suppOpen ? '收起配置' : '查看 / 编辑配置'}
            </button>
          </div>
        </div>

        {suppOpen && (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Section A: Verified Spectre Picker (PoE1) */}
            {caps.modules.spectres.enabled && (
            <div className="appraisal-box">
              <div className="card-header">
                <strong>{sectionIndex.get('spectres')} 召唤灵体 Spectres（直读本地 PoB 合法库，防拼错）</strong>
                <span className="muted" style={{ fontSize: 11 }}>已选 {spectres.length} / 10</span>
              </div>
              {spectres.length > 0 ? (
                <div className="chips" style={{ marginTop: 4 }}>
                  {spectres.map((s) => {
                    const meta = knownSpectresRef.current.get(s.id);
                    const label = s.name || (meta?.cnName ? `${meta.cnName} (${meta.enName})` : meta?.enName) || s.id;
                    return (
                      <span
                        key={s.id}
                        className="badge badge-info"
                        title={`PoB ID: ${s.id}${meta?.buffNote ? `\n效果：${meta.buffNote}` : ''}`}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        {label}
                        <button
                          type="button"
                          style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: 'inherit', fontWeight: 700 }}
                          onClick={() => {
                            setSpectres((prev) => prev.filter((x) => x.id !== s.id));
                            setSpectreFeedback(`已移除「${label}」（记得点保存生效）`);
                          }}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>尚未添加灵体，请从下方搜索选择。</div>
              )}
              <div className="actions-row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ width: 175, fontSize: 11 }}
                  placeholder="搜中文/别名/英文（如 笨重畸怪/绿球/怨毒）"
                  value={spectreQuery}
                  onChange={(e) => {
                    setSpectreQuery(e.target.value);
                    setSpectreFeedback(null);
                  }}
                />
                <select
                  className="select"
                  style={{ flex: 1, minWidth: 200, fontSize: 11 }}
                  value={selectedSpectreId}
                  onChange={(e) => {
                    setSelectedSpectreId(e.target.value);
                    setSpectreFeedback(null);
                  }}
                >
                  {(catalog?.spectres ?? []).length === 0 ? (
                    <option value="">无匹配灵体（可试试英文或关键词如 绿球/怨毒/坚定）</option>
                  ) : (
                    (catalog?.spectres ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {addedSpectreIds.has(s.id) ? '✓ 已添加 · ' : ''}
                        {s.cnName ? `${s.cnName} (${s.enName})` : s.enName}
                        {s.buffNote ? ` — ${s.buffNote}` : ''}
                      </option>
                    ))
                  )}
                </select>
                {spectreQuery.trim() && (
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    匹配 {(catalog?.spectres ?? []).length} 项
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={!selectedSpectreId || spectres.length >= 10 || addedSpectreIds.has(selectedSpectreId)}
                  onClick={handleAddSpectre}
                >
                  {addedSpectreIds.has(selectedSpectreId) ? '已在清单 ✓' : '+ 添加灵体'}
                </button>
              </div>
              {spectreFeedback && (
                <div style={{ fontSize: 11, marginTop: 4, color: 'var(--warn, #d97706)' }}>
                  {spectreFeedback}
                </div>
              )}
            </div>
            )}

            {/* Section B: Animate Guardian Gear with Full itemText Presets (PoE1) */}
            {caps.modules.animateGuardian.enabled && (
            <div className="appraisal-box">
              <div className="card-header">
                <strong>{sectionIndex.get('animateGuardian')} 幻化守卫装备 Animate Guardian（完整保留 PoB 词缀与 Roll 值）</strong>
                <span className="muted" style={{ fontSize: 11 }}>点常用传奇自动填入完整词缀，也可手贴自定义装备全文</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                {AG_SLOTS.map(({ slot, label }) => {
                  const current = agGear.find((x) => x.slot === slot);
                  const slotPresets = (catalog?.agPresets ?? []).filter((p) => p.slot === slot);
                  const matchedPreset = slotPresets.find(
                    (p) => current?.itemText && current.itemText.includes(p.enName)
                  );
                  const isEditing = editingAgSlot === slot;
                  return (
                    <div key={slot} style={{ borderBottom: '1px solid var(--border, rgba(128,128,128,0.18))', paddingBottom: 5 }}>
                      <div className="actions-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ width: 42, fontWeight: 600, fontSize: 11.5 }}>{label}</span>
                        <select
                          className="select"
                          style={{ flex: 1, minWidth: 180, fontSize: 11 }}
                          value={matchedPreset?.id ?? ''}
                          onChange={(e) => handleSelectAgPreset(slot, e.target.value)}
                        >
                          <option value="">
                            {current ? `自定义：${current.name ?? '已填词缀'}` : '— 未配置 / 选择常用传奇预设 —'}
                          </option>
                          {slotPresets.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.cnName} ({p.enName}) — {p.effectNote}
                            </option>
                          ))}
                        </select>
                        {current?.itemText && (
                          <span className="badge badge-green" style={{ fontSize: 10 }}>完整词缀 ✓</span>
                        )}
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => setEditingAgSlot(isEditing ? null : slot)}
                        >
                          {isEditing ? '收起词缀' : current?.itemText ? '查看/改词缀' : '贴自定义装备'}
                        </button>
                        {current && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => setAgGear((prev) => prev.filter((x) => x.slot !== slot))}
                          >
                            清空
                          </button>
                        )}
                      </div>
                      {isEditing && (
                        <textarea
                          className="input"
                          rows={5}
                          style={{ width: '100%', marginTop: 5, fontFamily: 'monospace', fontSize: 11 }}
                          placeholder={`粘贴该槽位（${label}）的完整 PoB 英文装备文本（Rarity: RARE / UNIQUE ...），保留全部词缀与 Roll 值`}
                          value={current?.itemText ?? ''}
                          onChange={(e) => handleUpdateAgItemText(slot, e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            )}

            {/* Section C: Structured 4-Slot Wickerman Viscera (PoE1 S31 Seasonal) */}
            {caps.modules.wickermanViscera.enabled ? (
            <div className="appraisal-box">
              <div className="card-header">
                <strong>{sectionIndex.get('wickermanViscera')} 柳条人脏器 Wickerman（S31 赛季 4 部位槽位 · 保留真实词缀与 Roll 值）</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  已配 {viscera.length} / 4 · 可搜 164 种脏器名，或点「贴全文」直接粘游戏 Ctrl+C 文本自动识别 Roll
                </span>
              </div>
              <datalist id="viscera-catalog-list">
                {(catalog?.visceraCatalog ?? []).map((vName) => (
                  <option key={vName} value={vName} />
                ))}
              </datalist>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                {VISCERA_SLOTS.map(({ slot, label }) => {
                  const current = viscera.find((x) => x.slot === slot);
                  const isEditing = editingVisceraSlot === slot;
                  const inferredPob = inferPobModFromCnViscera(current?.modSummary);
                  const alreadyInCustomMods = Boolean(
                    inferredPob &&
                      customModsText
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .includes(inferredPob)
                  );
                  return (
                    <div key={slot} style={{ borderBottom: '1px solid var(--border, rgba(128,128,128,0.18))', paddingBottom: 5 }}>
                      <div className="actions-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ width: 42, fontWeight: 600, fontSize: 11.5 }}>{label}</span>
                        <input
                          className="input"
                          list="viscera-catalog-list"
                          style={{ width: 155, fontSize: 11 }}
                          placeholder={`搜索/输入${label}脏器名`}
                          value={current?.name ?? ''}
                          onChange={(e) => handleUpdateVisceraField(slot, { name: e.target.value })}
                        />
                        <input
                          className="input"
                          style={{ flex: 1, minWidth: 160, fontSize: 11 }}
                          placeholder="基底词缀与实际 Roll 值（如 生效速度加快 19%）"
                          value={current?.modSummary ?? ''}
                          onChange={(e) => handleUpdateVisceraField(slot, { modSummary: e.target.value })}
                        />
                        {current?.rawText && (
                          <span className="badge badge-green" style={{ fontSize: 10 }}>含原文 ✓</span>
                        )}
                        {inferredPob && !alreadyInCustomMods && (
                          <button
                            type="button"
                            className="btn btn-xs btn-primary"
                            title={`自动写入 PoB 词缀：${inferredPob}`}
                            onClick={() => {
                              appendCombatPreset([inferredPob]);
                              onToast(`已将「${label}」写入下方 PoB 自定义词缀`);
                            }}
                          >
                            + 进 PoB 词缀
                          </button>
                        )}
                        {inferredPob && alreadyInCustomMods && (
                          <span className="badge badge-info" style={{ fontSize: 10 }}>已进 PoB ✓</span>
                        )}
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => setEditingVisceraSlot(isEditing ? null : slot)}
                        >
                          {isEditing ? '收起原文' : current?.rawText ? '查看/改原文' : '贴游戏全文'}
                        </button>
                        {current && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => setViscera((prev) => prev.filter((x) => x.slot !== slot))}
                          >
                            清空
                          </button>
                        )}
                      </div>
                      {isEditing && (
                        <textarea
                          className="input"
                          rows={5}
                          style={{ width: '100%', marginTop: 5, fontFamily: 'monospace', fontSize: 11 }}
                          placeholder={`直接粘贴游戏里 Ctrl+C 复制的「${label}」脏器完整文本，将自动提取名称、物等和 Roll 词缀`}
                          value={current?.rawText ?? ''}
                          onChange={(e) => handleUpdateVisceraRawText(slot, e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            ) : viscera.length > 0 ? (
              <details className="appraisal-box" style={{ fontSize: 11 }}>
                <summary className="muted" style={{ cursor: 'pointer' }}>
                  历史赛季遗留数据 · 柳条人脏器（{viscera.length}/4，{caps.modules.wickermanViscera.reason}，已只读保留）
                </summary>
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {viscera.map((v) => (
                    <div key={v.slot}>
                      <strong>[{v.slot}]</strong> {v.name}
                      {v.modSummary ? ` — ${v.modSummary}` : ''}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}

            {/* Section PoE2: Weapon Set & Spirit Notes */}
            {caps.modules.weaponSetSpirit.enabled && (
              <div className="appraisal-box">
                <div className="card-header">
                  <strong>{sectionIndex.get('weaponSetSpirit')} PoE2 武器组切换与精魂（Spirit）分配备注</strong>
                  <span className="muted" style={{ fontSize: 11 }}>记录双武器组用途与精魂保留分配，供 Copilot 诊断参考</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                  <div>
                    <div className="muted" style={{ fontSize: 11, marginBottom: 2 }}>武器组 I / II 切换用途（Weapon Set）</div>
                    <input
                      className="input"
                      style={{ width: '100%', fontSize: 11 }}
                      placeholder="例：武器组 I 刷图电弩（走移速/连锁），武器组 II 打 Boss 换诅咒/破甲副手"
                      value={weaponSetNotes}
                      onChange={(e) => setWeaponSetNotes(e.target.value)}
                    />
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: 11, marginBottom: 2 }}>精魂（Spirit）常驻技能分配</div>
                    <input
                      className="input"
                      style={{ width: '100%', fontSize: 11 }}
                      placeholder="例：总精魂 160 → 闪电之捷 30 + 灰烬之捷 30 + 疾风之舞 30 + 暴击时施放 60（余 10）"
                      value={spiritNotes}
                      onChange={(e) => setSpiritNotes(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Section D: PoB Custom Combat Modifiers (Universal PoE1/PoE2) */}
            <div className="appraisal-box">
              <div className="card-header">
                <strong>{sectionIndex.get('customMods')} PoB 生效自定义战斗词缀（自动注入 PoB{game === 'poe2' ? '2' : ''} 计算）</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  {game === 'poe2' ? '模拟敌人感电/暴露、临时精魂或战斗 Buff' : '柳条人精确增益、或临时模拟守卫光环'}
                </span>
              </div>
              <textarea
                className="input"
                rows={4}
                style={{ width: '100%', marginTop: 6, fontFamily: 'monospace', fontSize: 11 }}
                placeholder={
                  game === 'poe2'
                    ? '点击下方 PoE2 战斗假设一键填入，或输入标准英文 PoB2 词缀'
                    : '点击下方快捷模板一键填入，或由上方柳条人/Copilot 自动生成标准英文 PoB 词缀'
                }
                value={customModsText}
                onChange={(e) => setCustomModsText(e.target.value)}
              />
              {(catalog?.customCombatPresets?.length ?? 0) > 0 && (
                <div className="chips" style={{ marginTop: 6 }}>
                  <span className="muted" style={{ fontSize: 11 }}>一键填入战斗假设：</span>
                  {catalog!.customCombatPresets.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className="chip"
                      title={p.note}
                      onClick={() => appendCombatPreset(p.lines)}
                    >
                      + {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="actions-row" style={{ justifyContent: 'space-between' }}>
              {canMessage ? (
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => onSendChat(caps.chatPrompt(snapshot.character.name))}
                >
                  发截图/中文给 Copilot 自动录入
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={savingSupp || !canCallServer}
                onClick={handleSave}
              >
                {savingSupp ? '保存并重算中...' : '保存至 character-mcp 并重算 PoB'}
              </button>
            </div>
          </div>
        )}
      </div>
        </>
      )}

      {showCalc && (
        <>
          {/* 2. PoB Engine Export Prompt (if current snapshot not exported yet) */}
      {!pobCalc && game === 'poe1' && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-title" style={{ marginBottom: 2 }}>
                PoB 实时计算引擎（当前快照 {snapshot.snapshotId} 尚未导出 XML）
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                点击右侧按钮由 poe-character-mcp 导出当前快照的英文 PoB XML，即刻启用精确 DPS / EHP / 抗性与改词换装模拟。
              </div>
            </div>
            <button
              className="btn btn-xs btn-primary"
              disabled={pobExportBusy || !canCallServer}
              onClick={onExportPob}
            >
              {pobExportBusy ? '导出中...' : '生成当前快照 PoB 实算'}
            </button>
          </div>
        </div>
      )}

      {/* 3. Chinese-Friendly PoB Real-Time Simulator */}
      {pobCalc && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-title" style={{ marginBottom: 2 }}>
                PoB 真实计算与换装模拟 · v{pobCalc.pobVersion} ({pobCalc.buildName})
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                最大承伤 物 {Math.round(pobCalc.metrics.defence.physMaxHit).toLocaleString()} / 火{' '}
                {Math.round(pobCalc.metrics.defence.fireMaxHit).toLocaleString()} / 冰{' '}
                {Math.round(pobCalc.metrics.defence.coldMaxHit).toLocaleString()} / 雷{' '}
                {Math.round(pobCalc.metrics.defence.lightningMaxHit).toLocaleString()} / 混{' '}
                {Math.round(pobCalc.metrics.defence.chaosMaxHit).toLocaleString()} · 法压{' '}
                {pobCalc.metrics.defence.spellSuppressionChance}% · 力{pobCalc.metrics.attributes.str} 敏
                {pobCalc.metrics.attributes.dex} 智{pobCalc.metrics.attributes.int}
              </div>
            </div>
            <div className="actions-row">
              <button
                className={`btn btn-xs ${simMode === 'mod' ? 'btn-primary' : ''}`}
                onClick={() => setSimMode('mod')}
              >
                ① 现有装备加词缀
              </button>
              <button
                className={`btn btn-xs ${simMode === 'item' ? 'btn-primary' : ''}`}
                onClick={() => setSimMode('item')}
              >
                ② 替换整件装备
              </button>
            </div>
          </div>

          <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
            {simMode === 'mod'
              ? '用法：选一件身上的装备 → 点下方中文快捷词缀（或手填）→ 实时算出洗词缀/上工艺后的精确提升（不改动实际角色）。'
              : '用法：选要替换的装备位置 → 粘贴候选新装备的英文 PoB 文本 → 实时对比替换前后的 ΔDPS / ΔEHP / 抗性变化。'}
          </div>

          <div className="actions-row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
            <select
              className="select"
              value={simSlot}
              onChange={(e) => setSimSlot(e.target.value)}
              style={{ flex: 1, minWidth: 220 }}
            >
              {orderedSlots.map((s) => (
                <option key={s.slotName} value={s.slotName}>
                  {formatPobSlotCn(s.slotName, s.baseName, snapshot)}
                </option>
              ))}
            </select>
            <button
              className="btn btn-xs btn-primary"
              disabled={simBusy || !canCallServer}
              onClick={handleRunSim}
            >
              {simBusy ? 'PoB 计算中...' : 'PoB 实时模拟 (ΔDPS/ΔEHP)'}
            </button>
          </div>

          {simMode === 'mod' ? (
            <>
              {(catalog?.quickMods?.length ?? 0) > 0 && (
                <div className="chips" style={{ marginTop: 6 }}>
                  {catalog!.quickMods.map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      className="chip"
                      title={q.modLine}
                      onClick={() => appendQuickMod(q.modLine)}
                    >
                      + {q.label}
                    </button>
                  ))}
                  {simModsInput.trim() && (
                    <button
                      type="button"
                      className="chip"
                      onClick={() => setSimModsInput('')}
                    >
                      清空
                    </button>
                  )}
                </div>
              )}
              <textarea
                className="input"
                rows={2}
                style={{ width: '100%', marginTop: 6, fontFamily: 'monospace', fontSize: 11 }}
                placeholder="点上方中文快捷胶囊自动填入，或输入英文 PoB 词缀（每行一条）"
                value={simModsInput}
                onChange={(e) => setSimModsInput(e.target.value)}
              />
            </>
          ) : (
            <textarea
              className="input"
              rows={4}
              style={{ width: '100%', marginTop: 6, fontFamily: 'monospace', fontSize: 11 }}
              placeholder="粘贴候选装备的完整英文 PoB 文本（Rarity: RARE ...）；若只有中文，可直接发给对话中的 Copilot 帮你模拟"
              value={simItemText}
              onChange={(e) => setSimItemText(e.target.value)}
            />
          )}

          {simOutput && (
            <div className="appraisal-box" style={{ marginTop: 8 }}>
              <div className="card-header">
                <strong>{simOutput.title}</strong>
                <span className="badge badge-info">{simOutput.calcMs} ms</span>
              </div>
              <div className="chips" style={{ marginTop: 4 }}>
                <span className={`badge ${simOutput.delta.primaryDps >= 0 ? 'badge-green' : 'badge-red'}`}>
                  ΔDPS {simOutput.delta.primaryDps >= 0 ? '+' : ''}
                  {simOutput.delta.primaryDps}
                  {simOutput.delta.primaryDpsPct != null
                    ? ` (${simOutput.delta.primaryDpsPct >= 0 ? '+' : ''}${simOutput.delta.primaryDpsPct}%)`
                    : ''}
                </span>
                <span className={`badge ${simOutput.delta.totalEhp >= 0 ? 'badge-green' : 'badge-red'}`}>
                  ΔEHP {simOutput.delta.totalEhp >= 0 ? '+' : ''}
                  {simOutput.delta.totalEhp}
                </span>
                <span className={`badge ${simOutput.delta.physMaxHit >= 0 ? 'badge-green' : 'badge-red'}`}>
                  Δ物承伤 {simOutput.delta.physMaxHit >= 0 ? '+' : ''}
                  {simOutput.delta.physMaxHit}
                </span>
                <span className={`badge ${simOutput.delta.life >= 0 ? 'badge-green' : 'badge-red'}`}>
                  Δ血量 {simOutput.delta.life >= 0 ? '+' : ''}
                  {simOutput.delta.life}
                </span>
                <span className="badge badge-muted">
                  模拟后抗性 → 火{simOutput.afterRes.fire} 冰{simOutput.afterRes.cold} 雷
                  {simOutput.afterRes.lightning} 混{simOutput.afterRes.chaos}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. PoB Passive Tree Route Optimizer (Official Simplified Chinese via PoeCharm zh-rCN) */}
      {pobCalc && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-title" style={{ marginBottom: 2 }}>
                天赋路线优化扫描（PoB 实算 · 官方简中）
                {treeScanEntry && (
                  <span
                    className={`badge ${
                      treeScanEntry.triggerReason === 'level_up' || treeScanEntry.triggerReason === 'tree_changed'
                        ? 'badge-yellow'
                        : 'badge-info'
                    }`}
                    style={{ marginLeft: 6 }}
                  >
                    {treeScanEntry.triggerReason === 'level_up'
                      ? `升级触发 Lv${treeScanEntry.previousLevel ?? '?'}→Lv${treeScanEntry.characterLevel}`
                      : treeScanEntry.triggerReason === 'tree_changed'
                        ? '天赋变更自动重扫'
                        : treeScanEntry.triggerReason === 'initial'
                          ? '首次扫描'
                          : treeScanEntry.triggerReason === 'manual'
                            ? `${treeScanEntry.scan.calcMs}ms`
                            : '已缓存'}
                  </span>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                升级或改天赋后自动扫描当前路线附近 1~{treeMaxDist} 步可达大点、机制专精与可安全退点的半截/死胡同节点（全部为游戏内可搜简中译名）。
              </div>
            </div>
            <div className="actions-row" style={{ gap: 4 }}>
              <select
                className="select"
                value={treeSortBy}
                disabled={treeBusy || !canCallServer}
                onChange={(e) => {
                  const next = e.target.value as PobTreeScanSortBy;
                  setTreeSortBy(next);
                  void handleRunTreeScan(next, treeMaxDist);
                }}
                style={{ width: 'auto', fontSize: 11 }}
              >
                <option value="survival">生存优先</option>
                <option value="balanced">攻防均衡</option>
                <option value="dps">输出优先</option>
                <option value="physMaxHit">物理一击线</option>
                <option value="life">最大生命</option>
              </select>
              <select
                className="select"
                value={treeMaxDist}
                disabled={treeBusy || !canCallServer}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTreeMaxDist(next);
                  void handleRunTreeScan(treeSortBy, next);
                }}
                style={{ width: 'auto', fontSize: 11 }}
              >
                <option value={3}>≤3 点</option>
                <option value={4}>≤4 点</option>
                <option value={5}>≤5 点</option>
              </select>
              <button
                className="btn btn-xs btn-primary"
                disabled={treeBusy || !canCallServer}
                onClick={() => handleRunTreeScan()}
              >
                {treeBusy ? '扫描中...' : '重扫天赋'}
              </button>
            </div>
          </div>

          {passiveMap && (
            <div style={{ marginTop: 8 }}>
              <div className="actions-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <div className="actions-row" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 12 }}>天赋树定位</strong>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {treeFocus
                      ? `高亮：${treeFocus.label}`
                      : '点击下方任一条推荐，查看它在树上的位置与路径'}
                  </span>
                </div>
                <div className="actions-row" style={{ gap: 4 }}>
                  <span className="badge badge-muted">已点 {passiveMap.allocated.length} 点</span>
                  <span className="badge badge-muted">{passiveMap.game === 'poe2' ? 'PoE2 0_5' : 'PoE1 3_30'}</span>
                  {treeFocus && (
                    <button type="button" className="btn btn-xs" onClick={() => setTreeFocus(null)}>
                      显示全部
                    </button>
                  )}
                </div>
              </div>
              <PassiveTreeView map={passiveMap} focus={treeFocus} height={460} />
            </div>
          )}

          {treeScanEntry?.scan ? (
            <>
              <div className="actions-row" style={{ marginTop: 6, justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <div className="actions-row" style={{ gap: 4 }}>
                  <button
                    className={`btn btn-xs ${treeViewTab === 'add' ? 'btn-primary' : ''}`}
                    onClick={() => setTreeViewTab('add')}
                  >
                    推荐加点 ({treeScanEntry.scan.topAddNodes.length})
                  </button>
                  <button
                    className={`btn btn-xs ${treeViewTab === 'refund' ? 'btn-primary' : ''}`}
                    onClick={() => setTreeViewTab('refund')}
                  >
                    可退低效/死胡同 ({treeScanEntry.scan.lowValueAllocated.length})
                  </button>
                  <button
                    className={`btn btn-xs ${treeViewTab === 'extra' ? 'btn-primary' : ''}`}
                    onClick={() => setTreeViewTab('extra')}
                  >
                    专精 & 珠宝槽 ({treeScanEntry.scan.utilityMasteries.length + treeScanEntry.scan.nearbySockets.length})
                  </button>
                </div>
                {canMessage && (
                  <button
                    className="btn btn-xs"
                    onClick={() => {
                      const top3 = treeScanEntry.scan.topAddNodes
                        .slice(0, 3)
                        .map(
                          (n) =>
                            `「${n.nameCn}」(${n.points}点: ΔEHP ${n.delta.totalEhp >= 0 ? '+' : ''}${n.delta.totalEhp}, ΔDPS ${n.delta.primaryDpsPct ?? 0}%)`
                        )
                        .join('；');
                      const stubs = treeScanEntry.scan.lowValueAllocated
                        .filter((r) => r.isDeadEndStub && !r.breaksAttrReq && !r.breaksResCap)
                        .slice(0, 3)
                        .map((r) => `${r.nodes.map((x) => x.nameCn).join('+')}(退${r.refundPoints}点)`)
                        .join('、');
                      onSendChat(
                        `基于 PoB 刚扫出来的天赋路线收益（排序=${treeScanEntry.sortBy}，≤${treeScanEntry.maxDist}点）：推荐加点 ${top3}${stubs ? `；可安全退点 ${stubs}` : ''}。帮我评估下怎么调整最划算？`
                      );
                    }}
                  >
                    发给 Copilot 讨论改点
                  </button>
                )}
              </div>

              {treeViewTab === 'add' && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {treeScanEntry.scan.topAddNodes.slice(0, 6).map((n, idx) => {
                    const maxResTags: string[] = [];
                    if (n.maxResDelta.fire) maxResTags.push(`火上限+${n.maxResDelta.fire}%`);
                    if (n.maxResDelta.cold) maxResTags.push(`冰上限+${n.maxResDelta.cold}%`);
                    if (n.maxResDelta.lightning) maxResTags.push(`雷上限+${n.maxResDelta.lightning}%`);
                    if (n.maxResDelta.chaos) maxResTags.push(`混上限+${n.maxResDelta.chaos}%`);
                    return (
                      <div
                        key={n.id}
                        className="appraisal-box"
                        style={{
                          padding: '6px 8px',
                          cursor: 'pointer',
                          border: treeFocus?.id === n.id ? '1px solid #c8a45a' : undefined
                        }}
                        onClick={() => setTreeFocus({ id: n.id, path: n.path.map((step) => step.id), label: n.nameCn })}
                      >
                        <div className="card-header">
                          <div>
                            <strong>
                              {idx + 1}. {n.nameCn}
                            </strong>
                            {n.nameCn !== n.nameEn && (
                              <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>
                                ({n.nameEn})
                              </span>
                            )}
                          </div>
                          <span className="badge badge-info">{n.points} 点</span>
                        </div>
                        <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                          路径：{n.path.map((p) => p.nameCn).join(' → ')}
                        </div>
                        <div className="chips" style={{ marginTop: 4 }}>
                          <span className={`badge ${n.delta.totalEhp >= 0 ? 'badge-green' : 'badge-red'}`}>
                            ΔEHP {n.delta.totalEhp >= 0 ? '+' : ''}
                            {Math.round(n.delta.totalEhp).toLocaleString()} ({n.perPoint.ehpPct >= 0 ? '+' : ''}
                            {n.perPoint.ehpPct}%/点)
                          </span>
                          <span className={`badge ${n.delta.primaryDps >= 0 ? 'badge-green' : 'badge-red'}`}>
                            ΔDPS {n.delta.primaryDpsPct != null ? `${n.delta.primaryDpsPct >= 0 ? '+' : ''}${n.delta.primaryDpsPct}%` : '0%'} ({n.perPoint.dpsPct >= 0 ? '+' : ''}
                            {n.perPoint.dpsPct}%/点)
                          </span>
                          {n.delta.physMaxHit !== 0 && (
                            <span className="badge badge-muted">
                              Δ物承伤 {n.delta.physMaxHit >= 0 ? '+' : ''}
                              {Math.round(n.delta.physMaxHit)}
                            </span>
                          )}
                          {n.delta.life !== 0 && (
                            <span className="badge badge-muted">
                              Δ血量 {n.delta.life >= 0 ? '+' : ''}
                              {Math.round(n.delta.life)}
                            </span>
                          )}
                          {maxResTags.map((t) => (
                            <span key={t} className="badge badge-green">
                              {t}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {treeViewTab === 'refund' && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {treeScanEntry.scan.lowValueAllocated.slice(0, 6).map((r) => (
                    <div key={r.id} className="appraisal-box" style={{ padding: '6px 8px' }}>
                      <div className="card-header">
                        <div>
                          <span
                            className={`badge ${r.isDeadEndStub ? 'badge-yellow' : 'badge-muted'}`}
                            style={{ marginRight: 6 }}
                          >
                            {r.isDeadEndStub ? '半截/死胡同' : '叶子大点'}
                          </span>
                          <strong>{r.nodes.map((x) => x.nameCn).join(' + ')}</strong>
                        </div>
                        <span className="badge badge-info">可退 {r.refundPoints} 点</span>
                      </div>
                      <div className="chips" style={{ marginTop: 4 }}>
                        {r.breaksAttrReq && <span className="badge badge-red">⚠ 退点会断属性需求</span>}
                        {r.breaksResCap && <span className="badge badge-red">⚠ 退点会掉抗性上限</span>}
                        <span className="badge badge-muted">
                          ΔEHP {Math.round(r.delta.totalEhp).toLocaleString()} ({r.delta.totalEhpPct ?? 0}%)
                        </span>
                        <span className="badge badge-muted">ΔDPS {r.delta.primaryDpsPct ?? 0}%</span>
                        <span className="badge badge-muted">Δ血量 {Math.round(r.delta.life)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {treeViewTab === 'extra' && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {treeScanEntry.scan.utilityMasteries.slice(0, 5).map((m) => (
                    <div
                      key={`${m.id}-${m.effectId}`}
                      className="appraisal-box"
                      style={{
                        padding: '6px 8px',
                        cursor: 'pointer',
                        border: treeFocus?.id === m.id ? '1px solid #c8a45a' : undefined
                      }}
                      onClick={() => setTreeFocus({ id: m.id, path: m.path.map((step) => step.id), label: m.nameCn })}
                    >
                      <div className="card-header">
                        <strong>
                          {m.nameCn}
                          {m.nameCn !== m.nameEn && <span className="muted"> ({m.nameEn})</span>}
                        </strong>
                        <span className="badge badge-info">{m.points} 点</span>
                      </div>
                      <div style={{ fontSize: 11.5, marginTop: 2 }}>{(m.statsCn[0] ?? m.statsEn[0] ?? '').replace(/\n/g, ' / ')}</div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        路径：{m.path.map((p) => p.nameCn).join(' → ')}
                      </div>
                    </div>
                  ))}
                  {treeScanEntry.scan.nearbySockets.slice(0, 4).map((s) => (
                    <div
                      key={s.id}
                      className="appraisal-box"
                      style={{
                        padding: '6px 8px',
                        cursor: 'pointer',
                        border: treeFocus?.id === s.id ? '1px solid #c8a45a' : undefined
                      }}
                      onClick={() => setTreeFocus({ id: s.id, path: s.path.map((step) => step.id), label: s.nameCn })}
                    >
                      <div className="card-header">
                        <strong>💎 {s.nameCn}</strong>
                        <span className="badge badge-info">{s.points} 点</span>
                      </div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        路径：{s.path.map((p) => p.nameCn).join(' → ')}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
              尚未缓存当前角色天赋扫描，点击右上角「重扫天赋」立即用 PoB 实算附近节点收益。
            </div>
          )}
        </div>
      )}
        </>
      )}
    </>
  );
}
