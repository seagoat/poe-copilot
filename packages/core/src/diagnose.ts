import type {
  BuildGoalSpec,
  CharacterSnapshot,
  DiagnosticGap,
  DiagnosticMetric,
  DiagnosticReport,
  NormalizedItem,
  PobCalcSnapshotSummary,
  ResistanceStatus,
  ResistTargetSpec,
  Severity
} from './types.js';

interface ParsedResistTotals {
  fire: number;
  cold: number;
  lightning: number;
  chaos: number;
  spirit: number;
}

const SECONDARY_WEAPON_SLOTS = new Set(['Weapon2', 'Offhand2']);

function parseModResistances(mod: string, totals: ParsedResistTotals): void {
  // Ignore minion/totem-only resistance lines
  if (/召唤生物|图腾|Minion|Totem/i.test(mod)) return;

  // All elemental resistances: "+3% 所有元素抗性" / "所有元素抗性 +6%" / "+10% to all Elemental Resistances"
  const allEle =
    mod.match(/([+-]?\d+)%\s*所有元素抗性/) ??
    mod.match(/所有元素抗性\s*([+-]?\d+)%/) ??
    mod.match(/([+-]?\d+)%\s*to all Elemental Resistances/i);
  if (allEle) {
    const v = Number(allEle[1]);
    totals.fire += v;
    totals.cold += v;
    totals.lightning += v;
    return;
  }

  // Dual resistances: "+16% 冰霜与闪电抗性", "+15% 火焰与混沌抗性", etc.
  const dual =
    mod.match(/([+-]?\d+)%\s*(火焰|冰霜|闪电|混沌)(?:与|和)(火焰|冰霜|闪电|混沌)抗性/) ??
    mod.match(/(火焰|冰霜|闪电|混沌)(?:与|和)(火焰|冰霜|闪电|混沌)抗性\s*([+-]?\d+)%/);
  if (dual) {
    const v = Number(/^[+-]?\d+$/.test(dual[1]) ? dual[1] : dual[3]);
    const e1 = /^[+-]?\d+$/.test(dual[1]) ? dual[2] : dual[1];
    const e2 = /^[+-]?\d+$/.test(dual[1]) ? dual[3] : dual[2];
    for (const el of [e1, e2]) {
      if (el === '火焰') totals.fire += v;
      if (el === '冰霜') totals.cold += v;
      if (el === '闪电') totals.lightning += v;
      if (el === '混沌') totals.chaos += v;
    }
    return;
  }

  // Single resistance lines (PoE1 "+44% 火焰抗性" & PoE2 "火焰抗性 +27%")
  const patterns: Array<[keyof Omit<ParsedResistTotals, 'spirit'>, RegExp[]]> = [
    ['fire', [/([+-]?\d+)%\s*火焰抗性/, /火焰抗性\s*([+-]?\d+)%/, /([+-]?\d+)%\s*to Fire Resistance/i]],
    ['cold', [/([+-]?\d+)%\s*冰霜抗性/, /冰霜抗性\s*([+-]?\d+)%/, /([+-]?\d+)%\s*to Cold Resistance/i]],
    ['lightning', [/([+-]?\d+)%\s*闪电抗性/, /闪电抗性\s*([+-]?\d+)%/, /([+-]?\d+)%\s*to Lightning Resistance/i]],
    ['chaos', [/([+-]?\d+)%\s*混沌抗性/, /混沌抗性\s*([+-]?\d+)%/, /([+-]?\d+)%\s*to Chaos Resistance/i]]
  ];

  for (const [key, regexes] of patterns) {
    for (const rx of regexes) {
      const m = mod.match(rx);
      if (m) {
        // Skip conditional "per socketed" lines unless explicitly numeric flat
        if (/每个镶嵌的插槽/.test(mod)) continue;
        totals[key] += Number(m[1]);
        break;
      }
    }
  }

  // PoE2 Spirit lines: "+72 精魂", "+15 精魂"
  const spiritMatch = mod.match(/\+(\d+)\s*精魂/) ?? mod.match(/\+(\d+)\s*to Spirit/i);
  if (spiritMatch && !/每个镶嵌/.test(mod)) {
    totals.spirit += Number(spiritMatch[1]);
  }
}

function sumGearResistances(snapshot: CharacterSnapshot): ParsedResistTotals {
  const totals: ParsedResistTotals = { fire: 0, cold: 0, lightning: 0, chaos: 0, spirit: 0 };
  for (const item of snapshot.equipment) {
    if (item.slot && SECONDARY_WEAPON_SLOTS.has(item.slot)) continue;
    if (item.slot === 'Flask') continue;
    for (const mod of item.modsText) {
      parseModResistances(mod, totals);
    }
    // PoE2 per-socket mods like "每个镶嵌的插槽使混沌抗性 +13%" / "每个镶嵌的插槽使精魂 +12"
    if (snapshot.game === 'poe2' && (item.socketedCount ?? 0) > 0) {
      const count = item.socketedCount ?? 0;
      for (const mod of item.modsText) {
        const perChaos = mod.match(/每个镶嵌的插槽使混沌抗性\s*\+?(\d+)%/);
        if (perChaos) totals.chaos += Number(perChaos[1]) * count;
        const perSpirit = mod.match(/每个镶嵌的插槽使精魂\s*\+?(\d+)/);
        if (perSpirit) totals.spirit += Number(perSpirit[1]) * count;
      }
    }
  }
  for (const jewel of snapshot.jewels) {
    for (const mod of jewel.modsText) {
      parseModResistances(mod, totals);
    }
  }
  return totals;
}

function evaluateResistances(
  snapshot: CharacterSnapshot,
  goal: BuildGoalSpec,
  totals: ParsedResistTotals,
  pobCalc?: PobCalcSnapshotSummary | null
): { statuses: ResistanceStatus[]; gaps: DiagnosticGap[] } {
  const statuses: ResistanceStatus[] = [];
  const gaps: DiagnosticGap[] = [];

  const defs: Array<{ key: 'fire' | 'cold' | 'lightning' | 'chaos'; label: string; spec?: ResistTargetSpec }> = [
    { key: 'fire', label: '火焰抗性', spec: goal.resistTargets?.fire },
    { key: 'cold', label: '冰霜抗性', spec: goal.resistTargets?.cold },
    { key: 'lightning', label: '闪电抗性', spec: goal.resistTargets?.lightning },
    { key: 'chaos', label: '混沌抗性', spec: goal.resistTargets?.chaos }
  ];

  // Kitava penalty default in PoE1 is -60%; PoE2 endgame penalty varies (-40%/-60%), allow goal override
  const defaultOffset = snapshot.game === 'poe1' ? -60 : -40;
  const pobRes = pobCalc?.metrics?.resistances;

  for (const def of defs) {
    if (!def.spec) continue;
    const gearSum = totals[def.key];

    let current: number;
    let source: ResistanceStatus['source'];
    let note: string;
    const cap = def.spec.cap;

    if (pobRes && typeof pobRes[def.key] === 'number') {
      current = pobRes[def.key];
      source = 'pob_calc';
      const totalKey = `${def.key}Total` as 'fireTotal' | 'coldTotal' | 'lightningTotal' | 'chaosTotal';
      const overKey = `${def.key}OverCap` as 'fireOverCap' | 'coldOverCap' | 'lightningOverCap' | 'chaosOverCap';
      const totalVal = pobRes[totalKey];
      const overVal = pobRes[overKey];
      note = `PoB v${pobCalc!.pobVersion} 实算 (${pobCalc!.buildName})${totalVal != null ? ` · 总抗 ${totalVal}%` : ''}${overVal != null ? ` · 溢出 ${overVal >= 0 ? '+' : ''}${overVal}%` : ''}`;
    } else {
      const hasVerified =
        def.spec.verifiedCurrent != null &&
        (!def.spec.verifiedSnapshotId || def.spec.verifiedSnapshotId === snapshot.snapshotId);
      current = hasVerified
        ? def.spec.verifiedCurrent!
        : gearSum + (def.spec.baselineOffset ?? defaultOffset);
      source = hasVerified ? 'verified_snapshot' : 'gear_estimated';
      note = hasVerified
        ? `已对齐快照 ${snapshot.snapshotId} 基线（装备合计 +${gearSum}%）`
        : `装备/珠宝估算合计 +${gearSum}%（未接本地 PoB XML 精确天赋/光环值）`;
    }

    const delta = current - cap;

    let severity: Severity = 'green';
    if (delta < 0) {
      severity = delta <= -5 || def.key !== 'chaos' ? 'red' : 'yellow';
      if (def.key === 'chaos' && delta <= -5) severity = 'red';
    }

    statuses.push({
      element: def.key,
      label: def.label,
      current,
      cap,
      delta,
      severity,
      source,
      gearSum,
      note
    });

    // PoE2 gear-based estimates routinely miss per-socket modifiers, auras and
    // ascendancy bonuses, which produced bogus "resistance deficit" todos before
    // a PoB calculation existed. Only PoB/verified values may raise a gap there.
    const estimateOnly = source === 'gear_estimated' && snapshot.game === 'poe2';

    if (delta < 0 && !estimateOnly) {
      const srcLabel =
        source === 'pob_calc'
          ? `PoB ${pobCalc?.buildName ?? ''} 实算`
          : source === 'verified_snapshot'
            ? '已校准快照实测值'
            : '基于装备+基线估算';
      gaps.push({
        code: `RES_${def.key.toUpperCase()}_DEFICIT`,
        severity,
        category: 'resistance',
        title: `${def.label}未达上限 (${current}% / ${cap}%)`,
        summary: `当前差额 ${delta}%（${srcLabel}）。`,
        evidence: [
          `目标上限：${cap}%`,
          `当前数值：${current}%（差额 ${delta}%）`,
          `来源：${note}`
        ],
        suggestedAction:
          def.spec.recommendedFix ??
          `在戒指/鞋子/基底或工艺台补足至少 ${Math.abs(delta)}% ${def.label}。`,
        tradeHint: def.spec.tradeHint
      });
    }
  }

  return { statuses, gaps };
}

function evaluateFlasksPoe1(snapshot: CharacterSnapshot, goal: BuildGoalSpec): DiagnosticGap[] {
  if (snapshot.game !== 'poe1' || !goal.flaskRules) return [];
  const gaps: DiagnosticGap[] = [];
  const flasks = snapshot.equipment.filter((item) => item.slot === 'Flask');
  if (flasks.length === 0) return gaps;

  const utilityFlasks = flasks.filter((f) => !/生命药剂|魔力药剂|复合药剂/.test(f.typeLine));
  const lifeFlasks = flasks.filter((f) => /生命药剂/.test(f.typeLine));

  if (goal.flaskRules.checkUtilityOverlap) {
    const suffixBuckets = new Map<string, string[]>();
    const patterns: Array<[string, RegExp]> = [
      ['护甲提高%', /生效期间.*护甲提高\s*\d+%/],
      ['闪避提高%', /生效期间.*闪避.*提高\s*\d+%/],
      ['移动速度%', /生效期间.*移动速度加快\s*\d+%/],
      ['诅咒效果降低%', /生效期间.*诅咒效果降低\s*\d+%/],
      ['暴击率提高%', /生效期间.*暴击率提高\s*\d+%/],
      ['元素抗性%', /生效期间.*元素抗性/]
    ];
    for (const flask of utilityFlasks) {
      for (const [bucket, rx] of patterns) {
        if (flask.modsText.some((m) => rx.test(m))) {
          const list = suffixBuckets.get(bucket) ?? [];
          list.push(flask.typeLine || flask.name);
          suffixBuckets.set(bucket, list);
        }
      }
    }
    const overlaps = [...suffixBuckets.entries()].filter(([, list]) => list.length > 1);
    if (overlaps.length > 0) {
      gaps.push({
        code: 'FLASK_SUFFIX_OVERLAP',
        severity: 'red',
        category: 'flask',
        title: '功能药剂后缀词缀重叠（不叠加浪费）',
        summary: overlaps.map(([k, list]) => `${k}: ${list.join(' / ')}`).join('；'),
        evidence: overlaps.map(([k, list]) => `重复词缀 [${k}] 出现在：${list.join('、')}`),
        suggestedAction: 'PoE1 功能药剂同类百分比后缀取最高值不叠加，请用改造石洗掉重复项。',
        slot: 'Flask'
      });
    } else {
      gaps.push({
        code: 'FLASK_SUFFIX_CLEAN',
        severity: 'green',
        category: 'flask',
        title: `功能药剂零后缀重叠（${utilityFlasks.length} 瓶）`,
        summary: '4 瓶功能药剂后缀互不冲突，词缀利用率健康。',
        evidence: utilityFlasks.map((f) => `${f.typeLine}：${f.modsText.slice(0, 3).join(' / ')}`),
        suggestedAction: '保持现状。',
        slot: 'Flask'
      });
    }
  }

  if (goal.flaskRules.requireAutoUseEnchant) {
    const missingAuto = utilityFlasks.filter(
      (f) => !f.modsText.some((m) => /自动使用|邻近药剂使用/.test(m))
    );
    if (missingAuto.length > 0) {
      gaps.push({
        code: 'FLASK_AUTO_ENCHANT_MISSING',
        severity: 'yellow',
        category: 'flask',
        title: `${missingAuto.length} 瓶功能药剂缺少自动触发附魔`,
        summary: missingAuto.map((f) => f.typeLine).join('、'),
        evidence: missingAuto.map((f) => `${f.typeLine} 无「充能全满时自动使用」附魔`),
        suggestedAction: '工艺台用灌注宝珠打上「充能全满时自动使用」。',
        slot: 'Flask'
      });
    }
  }

  if (goal.flaskRules.requireBleedImmunityOnLifeFlask && lifeFlasks.length > 0) {
    const hasBleed = lifeFlasks.some((f) => f.modsText.some((m) => /免疫流血|腐化之血/.test(m)));
    if (!hasBleed) {
      gaps.push({
        code: 'FLASK_BLEED_IMMUNITY_MISSING',
        severity: 'red',
        category: 'flask',
        title: '生命药剂缺少免疫流血 / 腐化之血',
        summary: '高阶红图与 Boss 战极易因腐化之血暴毙。',
        evidence: lifeFlasks.map((f) => `${f.typeLine}：${f.modsText.join(' / ')}`),
        suggestedAction: '野兽祭坛或改造石洗出立即回复 + 免疫流血与腐化之血。',
        slot: 'Flask'
      });
    }
  }

  return gaps;
}

function evaluateGemTargets(snapshot: CharacterSnapshot, goal: BuildGoalSpec): DiagnosticGap[] {
  const gaps: DiagnosticGap[] = [];
  if (!goal.gemTargets || goal.gemTargets.length === 0) return gaps;

  const missingQualitySupports: string[] = [];
  const missingQualityActives: string[] = [];
  const missingLevelGems: string[] = [];

  for (const rule of goal.gemTargets) {
    const matches = snapshot.skills.filter(
      (s) => s.name.includes(rule.nameMatch) || s.typeLine.includes(rule.nameMatch)
    );
    if (matches.length === 0) continue;

    // Pick best copy of that gem
    const best = [...matches].sort(
      (a, b) => (b.level ?? 0) * 100 + (b.quality ?? 0) - ((a.level ?? 0) * 100 + (a.quality ?? 0))
    )[0];

    const lv = best.level ?? 0;
    const q = best.quality ?? 0;

    if (rule.minLevel != null && lv < rule.minLevel) {
      missingLevelGems.push(`${best.name} (${lv}/${q}，目标 Lv${rule.minLevel}，槽位 ${best.slot ?? '?'})`);
    }
    if (rule.minQuality != null && q < rule.minQuality) {
      const label = `${best.name} (${lv}/${q} → 目标 ${rule.minQuality}%，槽位 ${best.slot ?? '?'}${rule.note ? `；${rule.note}` : ''})`;
      if (rule.isSupport) {
        missingQualitySupports.push(label);
      } else {
        missingQualityActives.push(label);
      }
    }
  }

  if (missingQualitySupports.length > 0) {
    gaps.push({
      code: 'GEM_SUPPORT_QUALITY',
      severity: 'yellow',
      category: 'gem',
      title: `${missingQualitySupports.length} 颗辅助宝石未满品质`,
      summary: '辅助石仍适用「20级 + 1 宝石匠的棱镜卖 NPC → 1/20」配方。',
      evidence: missingQualitySupports,
      suggestedAction: '20 级辅助石直接卖 NPC + 1 棱镜换 1/20 重练（接近满品质的直接补棱镜即可）。'
    });
  }

  if (missingQualityActives.length > 0) {
    gaps.push({
      code: 'GEM_ACTIVE_QUALITY',
      severity: 'yellow',
      category: 'gem',
      title: `${missingQualityActives.length} 颗主动技能石未满品质`,
      summary: '注意：PoE1 3.23+ 主动技能石已移除卖店 1/20 配方，切勿误卖！',
      evidence: missingQualityActives,
      suggestedAction: '直接砸宝石匠的棱镜，或跑终极迷宫圣泉洗品质。'
    });
  }

  if (missingLevelGems.length > 0) {
    gaps.push({
      code: 'GEM_LEVEL_BELOW_TARGET',
      severity: 'yellow',
      category: 'gem',
      title: `${missingLevelGems.length} 颗核心技能等级未达标`,
      summary: missingLevelGems.join('；'),
      evidence: missingLevelGems,
      suggestedAction: '副手补练或市集直接淘 20/20 / 21/20 成品。'
    });
  }

  return gaps;
}

function evaluateSlotChecks(snapshot: CharacterSnapshot, goal: BuildGoalSpec): DiagnosticGap[] {
  const gaps: DiagnosticGap[] = [];
  if (!goal.slotChecks || goal.slotChecks.length === 0) return gaps;

  for (const rule of goal.slotChecks) {
    const candidates = snapshot.equipment.filter((item) => {
      if (item.slot !== rule.slot) return false;
      if (rule.itemMatch) {
        const hay = `${item.name} ${item.typeLine} ${item.baseType}`;
        return hay.includes(rule.itemMatch);
      }
      return true;
    });

    if (candidates.length === 0) {
      gaps.push({
        code: `SLOT_${rule.id.toUpperCase()}`,
        severity: rule.severity ?? 'yellow',
        category: 'slot',
        title: `${rule.title}（未找到对应部位 ${rule.slot}）`,
        summary: `当前快照未检出槽位 ${rule.slot}${rule.itemMatch ? ` (${rule.itemMatch})` : ''}。`,
        evidence: [`槽位：${rule.slot}`],
        suggestedAction: rule.suggestedAction,
        slot: rule.slot,
        tradeHint: rule.tradeHint
      });
      continue;
    }

    const item: NormalizedItem = candidates[0];
    let failed = false;
    const evidence: string[] = [
      `装备：${item.name ? `${item.name} · ` : ''}${item.typeLine} (ilvl ${item.ilvl ?? '?'})`
    ];

    if (rule.requireModRegex) {
      const rx = new RegExp(rule.requireModRegex, 'i');
      const matched = item.modsText.filter((m) => rx.test(m));
      const minMatches = rule.minMatches ?? 1;
      if (matched.length < minMatches) {
        failed = true;
        evidence.push(`未命中期望词缀（命中 ${matched.length}/${minMatches}）`);
      } else {
        evidence.push(`已命中：${matched.join(' / ')}`);
      }
    }

    if (rule.forbidModRegex) {
      const rx = new RegExp(rule.forbidModRegex, 'i');
      const forbidden = item.modsText.filter((m) => rx.test(m));
      if (forbidden.length > 0) {
        failed = true;
        evidence.push(`命中待替换旧词缀：${forbidden.join(' / ')}`);
      }
    }

    if (rule.numericModRegex && rule.minValue != null) {
      const rx = new RegExp(rule.numericModRegex, 'i');
      const mode = rule.numericMatchMode ?? 'max';
      let pickedVal: number | null = null;
      let matchedLine: string | null = null;
      for (const mod of item.modsText) {
        const m = mod.match(rx);
        if (m && m[1] != null) {
          const val = Number(m[1]);
          if (!Number.isFinite(val)) continue;
          if (mode === 'first') {
            pickedVal = val;
            matchedLine = mod;
            break;
          }
          if (
            pickedVal == null ||
            (mode === 'max' && val > pickedVal) ||
            (mode === 'min' && val < pickedVal)
          ) {
            pickedVal = val;
            matchedLine = mod;
          }
        }
      }
      if (pickedVal == null || pickedVal < rule.minValue) {
        failed = true;
        evidence.push(
          pickedVal == null
            ? `未找到目标数值词缀（目标 >= ${rule.minValue}）`
            : `当前数值 ${pickedVal} < 目标 ${rule.minValue}（词缀：${matchedLine}）`
        );
      } else {
        evidence.push(`数值达标：${pickedVal} >= ${rule.minValue}（${matchedLine}）`);
      }
    }

    gaps.push({
      code: `SLOT_${rule.id.toUpperCase()}`,
      severity: failed ? (rule.severity ?? 'yellow') : 'green',
      category: 'slot',
      title: failed ? rule.title : `已达标：${rule.title}`,
      summary: failed ? rule.suggestedAction : '当前快照已通过该部位规则校验。',
      evidence,
      suggestedAction: failed ? rule.suggestedAction : '已满足目标，无需调整。',
      slot: rule.slot,
      tradeHint: failed ? rule.tradeHint : undefined
    });
  }

  return gaps;
}

function evaluatePoe2Rules(
  snapshot: CharacterSnapshot,
  goal: BuildGoalSpec,
  totals: ParsedResistTotals
): DiagnosticGap[] {
  if (snapshot.game !== 'poe2') return [];
  const gaps: DiagnosticGap[] = [];
  const rules = goal.poe2Rules ?? { checkAugmentSockets: true, minSkillLevel: 18 };

  if (rules.checkAugmentSockets !== false) {
    const unfilled = snapshot.equipment.filter(
      (item) => (item.socketCount ?? 0) > 0 && (item.socketedCount ?? 0) < (item.socketCount ?? 0)
    );
    if (unfilled.length > 0) {
      gaps.push({
        code: 'POE2_EMPTY_AUGMENT_SOCKETS',
        severity: 'red',
        category: 'poe2',
        title: `${unfilled.length} 件装备存在未插满的符文/魂核插槽`,
        summary: unfilled.map((i) => `${i.slot}:${i.typeLine} (${i.socketedCount}/${i.socketCount})`).join('、'),
        evidence: unfilled.map((i) => `${i.slot} ${i.name || i.typeLine}：已插 ${i.socketedCount}/${i.socketCount}`),
        suggestedAction: '尽快补齐抗性/生命/精魂类符文或魂核，免费提升面板。'
      });
    } else {
      const socketedItems = snapshot.equipment.filter((i) => (i.socketCount ?? 0) > 0);
      gaps.push({
        code: 'POE2_AUGMENT_SOCKETS_FULL',
        severity: 'green',
        category: 'poe2',
        title: `全部装备增幅插槽已插满（${socketedItems.length} 件）`,
        summary: '所有可镶嵌符文/魂核装备均无空槽。',
        evidence: socketedItems.map((i) => `${i.slot} ${i.typeLine} (${i.socketedCount}/${i.socketCount})`),
        suggestedAction: '保持现状；后续可按缺口替换为高阶魂核。'
      });
    }
  }

  if (rules.minSkillLevel != null) {
    const lowSkills = snapshot.skills.filter((s) => !s.support && (s.level ?? 0) > 0 && (s.level ?? 0) < rules.minSkillLevel!);
    if (lowSkills.length > 0) {
      gaps.push({
        code: 'POE2_LOW_SKILL_LEVEL',
        severity: 'yellow',
        category: 'poe2',
        title: `${lowSkills.length} 个主动技能低于 Lv${rules.minSkillLevel}`,
        summary: lowSkills.map((s) => `${s.name}(Lv${s.level})`).join('、'),
        evidence: lowSkills.map((s) => `${s.name}：当前 Lv${s.level}，孔数 ${s.socketCount ?? '?'}`),
        suggestedAction: '优先用高阶未切割技能宝石升级主力输出与核心触发技能；工具技能可按蓝耗/属性保留低级。'
      });
    }
  }

  if (rules.minSpirit != null) {
    // Quest gives +100 base Spirit in PoE2 campaign
    const estimatedSpirit = totals.spirit + 100;
    if (estimatedSpirit < rules.minSpirit) {
      gaps.push({
        code: 'POE2_SPIRIT_DEFICIT',
        severity: 'yellow',
        category: 'poe2',
        title: `精魂（Spirit）估算不足 (${estimatedSpirit} / ${rules.minSpirit})`,
        summary: `装备提供 +${totals.spirit}，含剧情基础 +100 共约 ${estimatedSpirit}。`,
        evidence: [`目标精魂：${rules.minSpirit}`, `装备精魂合计：+${totals.spirit}`],
        suggestedAction: '在项链/胸甲/权杖或魂核上补充精魂以开全光环与持续增益。'
      });
    }
  }

  if (snapshot.profile?.totalTalentCount && snapshot.profile?.assignedTalentCount != null) {
    const unused = snapshot.profile.totalTalentCount - snapshot.profile.assignedTalentCount;
    if (unused > 0) {
      gaps.push({
        code: 'POE2_UNASSIGNED_TALENTS',
        severity: 'yellow',
        category: 'poe2',
        title: `存在 ${unused} 点未分配/差异天赋点（${snapshot.profile.assignedTalentCount}/${snapshot.profile.totalTalentCount}）`,
        summary: 'WeGame 档案显示总天赋与已分配天赋存在差值，请核对武器专精点与剧情书是否遗漏。',
        evidence: [
          `总计：${snapshot.profile.totalTalentCount}，已分配：${snapshot.profile.assignedTalentCount}`,
          `武器套装1：${snapshot.passives.weaponSet1Count ?? 0} 点 / 武器套装2：${snapshot.passives.weaponSet2Count ?? 0} 点`
        ],
        suggestedAction: '游戏内检查天赋树与武器套装专精点是否完全利用。'
      });
    }
  }

  return gaps;
}

function detectWeaponKind(weapon: NormalizedItem | undefined): 'bow' | 'trap' | 'dagger' | 'wand' | 'crossbow' | 'other' | null {
  if (!weapon) return null;
  const text = `${weapon.typeLine} ${weapon.baseType} ${weapon.name}`.toLowerCase();
  if (/陷阱|\btrap\b/.test(text)) return 'trap';
  if (/战弩|弩|crossbow/.test(text)) return 'crossbow';
  if (/弓|\bbow\b/.test(text)) return 'bow';
  if (/匕首|短剑|小刀|利刃|刺刃|dagger|dirk/.test(text)) return 'dagger';
  if (/法杖|长杖|权杖|节杖|wand|staff|sceptre/.test(text)) return 'wand';
  return 'other';
}

function detectGoalWeaponIntent(goal: BuildGoalSpec): 'bow' | 'trap' | 'dagger' | 'crossbow' | null {
  const hay = `${goal.title} ${goal.mainSkill ?? ''} ${goal.archetype}`.toLowerCase();
  // Avoid false triggers on uncalibrated default goals
  if (/未定标|默认构筑基线/.test(hay)) return null;
  const hasBow = /瓦斯之箭|毒气箭|闪电箭|龙卷射击|弓|gas arrow|lightning arrow|\bbow\b/.test(hay);
  const hasTrap = /冻结陷阱|震荡陷阱|破片陷阱|集束陷阱|虚空陷阱|陷阱流|陷阱开荒|\btrap\b/.test(hay);
  const hasDagger = /回旋之刃|蝮蛇打击|匕首流|双持匕首|whirling blades|\bdagger\b/.test(hay);
  const hasCrossbow = /战弩|crossbow/.test(hay);
  const hits = [hasBow && 'bow', hasTrap && 'trap', hasDagger && 'dagger', hasCrossbow && 'crossbow'].filter(
    Boolean
  ) as Array<'bow' | 'trap' | 'dagger' | 'crossbow'>;
  // If goal explicitly describes a bow-focused build without mentioning traps as primary, or vice versa:
  if (hits.length === 1) return hits[0];
  if (goal.mainSkill) {
    const ms = goal.mainSkill.toLowerCase();
    if (/箭|弓|arrow|shot|bow/.test(ms)) return 'bow';
    if (/陷阱|trap/.test(ms)) return 'trap';
    if (/匕首|回旋之刃|蝮蛇|dagger|whirling/.test(ms)) return 'dagger';
  }
  return null;
}

/**
 * F-012: Detect when a character has pivoted main skill or weapon archetype while
 * `build-goal.yaml` is still stuck on an obsolete leveling / previous build.
 */
export function evaluateBuildDrift(snapshot: CharacterSnapshot, goal: BuildGoalSpec): DiagnosticGap[] {
  const gaps: DiagnosticGap[] = [];
  const activeSkills = snapshot.skills.filter((s) => !s.support && (s.name || s.typeLine));
  const goalMain = goal.mainSkill?.trim() || null;

  let mainSkillMissing = false;
  if (goalMain && activeSkills.length >= 2) {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');
    const target = norm(goalMain);
    const matched = activeSkills.some((s) => {
      const n1 = norm(s.name || '');
      const n2 = norm(s.typeLine || '');
      return (n1 && (n1.includes(target) || target.includes(n1))) || (n2 && (n2.includes(target) || target.includes(n2)));
    });
    if (!matched) {
      mainSkillMissing = true;
    }
  }

  const mainWeapon = snapshot.equipment.find((it) => it.slot === 'Weapon');
  const actualKind = detectWeaponKind(mainWeapon);
  const expectedKind = detectGoalWeaponIntent(goal);
  const weaponDrift = Boolean(expectedKind && actualKind && actualKind !== 'other' && actualKind !== expectedKind);

  if (mainSkillMissing || weaponDrift) {
    const kindCn: Record<string, string> = {
      bow: '弓类',
      trap: '陷阱',
      dagger: '匕首',
      crossbow: '战弩',
      wand: '法杖/权杖'
    };
    const evidence: string[] = [];
    if (mainSkillMissing && goalMain) {
      evidence.push(`目标主技能：${goalMain}（当前快照未装备该主动技能）`);
      evidence.push(`当前快照主动技能：${activeSkills.slice(0, 8).map((s) => s.name || s.typeLine).join('、')}`);
    }
    if (weaponDrift && expectedKind && actualKind) {
      evidence.push(
        `目标流派武器倾向：${kindCn[expectedKind] ?? expectedKind}（${goal.title}） vs 当前主手：${mainWeapon?.name || mainWeapon?.typeLine || '?'}（${kindCn[actualKind] ?? actualKind}）`
      );
    }
    gaps.push({
      code: mainSkillMissing && weaponDrift ? 'BUILD_DRIFT_ARCHETYPE' : 'BUILD_DRIFT_MAIN_SKILL',
      severity: mainSkillMissing && weaponDrift ? 'red' : 'yellow',
      category: 'system',
      title: `流派目标可能已过时（${goal.title}）`,
      summary: weaponDrift
        ? '当前主手武器与目标构筑流派不一致，说明角色可能已转型但未同步 build-goal.yaml 与待办。'
        : `当前快照未找到目标主技能「${goalMain}」，目标配置与逐部位词缀建议可能已偏离实战方案。`,
      evidence,
      suggestedAction:
        '在对话中让 Copilot 执行「四表同步」：更新 build-goal.yaml（主技能/策略/升级路线/里程碑）、归档旧阶段待办并刷新 dossier。'
    });
  }

  return gaps;
}

const SEVERITY_RANK: Record<Severity, number> = { red: 0, yellow: 1, green: 2 };

export function diagnoseBuild(
  snapshot: CharacterSnapshot,
  goal: BuildGoalSpec,
  pobCalc?: PobCalcSnapshotSummary | null
): DiagnosticReport {
  const totals = sumGearResistances(snapshot);
  const { statuses: resistances, gaps: resGaps } = evaluateResistances(snapshot, goal, totals, pobCalc);

  const gaps: DiagnosticGap[] = [
    ...evaluateBuildDrift(snapshot, goal),
    ...resGaps,
    ...evaluateSlotChecks(snapshot, goal),
    ...evaluateGemTargets(snapshot, goal),
    ...evaluateFlasksPoe1(snapshot, goal),
    ...evaluatePoe2Rules(snapshot, goal, totals)
  ];

  gaps.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  const red = gaps.filter((g) => g.severity === 'red').length;
  const yellow = gaps.filter((g) => g.severity === 'yellow').length;
  const green = gaps.filter((g) => g.severity === 'green').length;
  const overallStatus: Severity = red > 0 ? 'red' : yellow > 0 ? 'yellow' : 'green';

  const metrics: DiagnosticMetric[] = [
    {
      key: 'level',
      label: '等级 / 升华',
      value: `Lv${snapshot.character.level} ${snapshot.character.className}`,
      severity: 'green',
      source: 'snapshot'
    },
    {
      key: 'equipment',
      label: '已穿装备 / 珠宝',
      value: `${snapshot.counts.equipment} 件 / ${snapshot.counts.treeJewels} 珠`,
      severity: 'green',
      source: 'snapshot'
    },
    {
      key: 'passives',
      label: snapshot.game === 'poe2' ? '天赋点 (WS1/WS2)' : '天赋点 / 专精',
      value:
        snapshot.game === 'poe2'
          ? `${snapshot.passives.nodeCount ?? '?'} (${snapshot.passives.weaponSet1Count ?? 0}/${snapshot.passives.weaponSet2Count ?? 0})`
          : `${snapshot.passives.nodeCount ?? '?'} 点 / ${snapshot.passives.masteryEffectCount ?? '?'} 专精`,
      severity: 'green',
      source: 'snapshot'
    }
  ];

  if (pobCalc) {
    const pm = pobCalc.metrics;
    metrics.push(
      {
        key: 'pob_dps',
        label: pm.isMinion ? 'PoB 召唤物 DPS' : 'PoB 核心 DPS',
        value: Math.round(pm.primaryDps).toLocaleString(),
        target: `${pobCalc.mainSkill ?? pm.primaryDpsSource}`,
        severity: 'green',
        source: 'pob_calc'
      },
      {
        key: 'pob_ehp',
        label: 'PoB 总 EHP / 血盾',
        value: Math.round(pm.defence.totalEhp).toLocaleString(),
        target: `血 ${pm.defence.life} / 盾 ${pm.defence.energyShield}`,
        severity: 'green',
        source: 'pob_calc'
      },
      {
        key: 'pob_maxhit',
        label: 'PoB 最大承伤 (物/混)',
        value: `${Math.round(pm.defence.physMaxHit).toLocaleString()} / ${Math.round(pm.defence.chaosMaxHit).toLocaleString()}`,
        target: `格挡 ${pm.defence.blockChance}% / 法格 ${pm.defence.spellBlockChance}%`,
        severity: pm.defence.physMaxHit < 8000 ? 'yellow' : 'green',
        source: 'pob_calc'
      }
    );
  } else {
    metrics.push({
      key: 'pob_calc',
      label: 'PoB 实时计算',
      value: snapshot.game === 'poe1' ? '待导出当前快照 XML' : 'PoE2 待上游支持',
      target: snapshot.game === 'poe1' ? 'poe-character-mcp → pob-calc' : 'C-02 排期中',
      severity: 'yellow',
      source: 'goal_baseline'
    });
  }

  if (snapshot.game === 'poe2') {
    metrics.splice(3, 0, {
      key: 'spirit',
      label: '精魂估算 (含剧情+100)',
      value: `${totals.spirit + 100}`,
      target: goal.poe2Rules?.minSpirit ? `>= ${goal.poe2Rules.minSpirit}` : undefined,
      severity: goal.poe2Rules?.minSpirit && totals.spirit + 100 < goal.poe2Rules.minSpirit ? 'yellow' : 'green',
      source: 'snapshot'
    });
  }

  return {
    game: snapshot.game,
    goalId: goal.id,
    goalTitle: goal.title,
    snapshotId: snapshot.snapshotId,
    generatedAt: new Date().toISOString(),
    character: snapshot.character,
    summary: {
      red,
      yellow,
      green,
      overallStatus,
      pobCalcAvailable: Boolean(pobCalc)
    },
    pobCalc: pobCalc ?? null,
    resistances,
    metrics,
    gaps,
    roadmap: [...goal.upgradeRoadmap].sort((a, b) => a.order - b.order),
    reservedStash: goal.reservedStash,
    mechanicsNotes: goal.mechanicsNotes,
    warnings: [
      ...snapshot.warnings,
      ...(pobCalc
        ? [
            `PoB v${pobCalc.pobVersion} 实算已绑定快照 ${snapshot.snapshotId}（来源：poe-character-mcp pob_export → ${pobCalc.buildName}）。`
          ]
        : [
            snapshot.game === 'poe1'
              ? `当前快照 ${snapshot.snapshotId} 尚未生成对应的 PoB XML（可点击「生成当前快照 PoB 实算」由 poe-character-mcp 导出，绝不混用旧手工档）。`
              : 'PoE2 暂未接入 poe-character-mcp pob_export（契约 C-02 排期中），当前展示快照硬规则诊断。'
          ])
    ]
  };
}
