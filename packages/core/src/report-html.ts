import type {
  CopilotDashboardState,
  ItemAnnotation,
  NormalizedItem,
  NormalizedJewel,
  NormalizedSkill,
  Severity
} from './types.js';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 10_000 && digits === 0) return Math.round(n).toLocaleString('en-US');
  return n.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function sevBadge(sev: Severity): string {
  if (sev === 'red') return '<span class="badge badge-red">严重</span>';
  if (sev === 'yellow') return '<span class="badge badge-yellow">优化</span>';
  return '<span class="badge badge-green">达标</span>';
}

function prioBadge(prio: string): string {
  if (prio === 'P0') return '<span class="badge badge-red">P0</span>';
  if (prio === 'P1') return '<span class="badge badge-yellow">P1</span>';
  return '<span class="badge badge-info">P2</span>';
}

function rarityClass(rarity: string | null | undefined): string {
  const r = String(rarity ?? '').toLowerCase();
  if (r === 'unique' || r === 'relic') return 'rar-unique';
  if (r === 'rare') return 'rar-rare';
  if (r === 'magic') return 'rar-magic';
  return 'rar-normal';
}

const SLOT_ORDER = [
  'Weapon',
  'Offhand',
  'Helm',
  'BodyArmour',
  'Gloves',
  'Boots',
  'Amulet',
  'Ring',
  'Ring2',
  'Belt',
  'Weapon2',
  'Offhand2'
];

const SLOT_LABEL: Record<string, string> = {
  Weapon: '主手武器',
  Offhand: '副手/盾牌',
  Weapon2: '副手切换 1',
  Offhand2: '副手切换 2',
  Helm: '头盔',
  BodyArmour: '胸甲',
  Gloves: '手套',
  Boots: '鞋子',
  Amulet: '项链',
  Ring: '戒指 1',
  Ring2: '戒指 2',
  Belt: '腰带',
  Flask: '药剂'
};

function renderAnnotationTag(ann?: ItemAnnotation | null): string {
  if (!ann) return '';
  const parts: string[] = [];
  if (ann.market && ann.market.price != null) {
    parts.push(`估价 ${ann.market.price} ${ann.market.currency ?? ''}`.trim());
  }
  if (ann.build?.reason) {
    parts.push(ann.build.reason);
  }
  if (parts.length === 0) return '';
  return `<div class="ann-line">🏷 ${esc(parts.join(' · '))}</div>`;
}

function renderItemCard(
  item: NormalizedItem,
  slotSkills: NormalizedSkill[] = [],
  ann?: ItemAnnotation | null
): string {
  const slotTitle = SLOT_LABEL[item.slot ?? ''] ?? item.slot ?? '部位';
  const title = [item.name, item.typeLine].filter(Boolean).join(' · ') || '未命名物品';
  const tags: string[] = [];
  if (item.ilvl) tags.push(`ilvl ${item.ilvl}`);
  if (item.links && item.links >= 4) tags.push(`${item.links}L`);
  if (item.sockets) tags.push(item.sockets);
  if (item.corrupted) tags.push('已腐化');

  const modsHtml = (item.modsText ?? []).map((m: string) => `<li>${esc(m)}</li>`).join('');

  let gemsHtml = '';
  if (slotSkills.length > 0) {
    const pills = slotSkills
      .map((g: NormalizedSkill) => {
        const lq = `${g.level ?? '?'}/${g.quality ?? 0}%`;
        const cls = g.support ? 'gem-pill gem-sup' : 'gem-pill gem-act';
        return `<span class="${cls}">${esc(g.typeLine || g.name)} <b>${esc(lq)}</b></span>`;
      })
      .join('');
    gemsHtml = `<div class="gem-row">${pills}</div>`;
  }

  return `<article class="item-card ${rarityClass(item.rarity)}">
    <div class="item-head">
      <span class="slot-tag">${esc(slotTitle)}</span>
      <span class="item-meta">${esc(tags.join(' · '))}</span>
    </div>
    <div class="item-name">${esc(title)}</div>
    ${modsHtml ? `<ul class="mod-list">${modsHtml}</ul>` : '<div class="muted">无显式词缀</div>'}
    ${gemsHtml}
    ${renderAnnotationTag(ann)}
  </article>`;
}

function renderJewelCard(jewel: NormalizedJewel): string {
  const title = [jewel.name, jewel.typeLine].filter(Boolean).join(' · ') || '未命名珠宝';
  const tags: string[] = [];
  if (jewel.ilvl) tags.push(`ilvl ${jewel.ilvl}`);
  if (jewel.socketId) tags.push(`槽位 ${jewel.socketId}`);
  const modsHtml = (jewel.modsText ?? []).map((m: string) => `<li>${esc(m)}</li>`).join('');
  return `<article class="item-card ${rarityClass(jewel.rarity)}">
    <div class="item-head">
      <span class="slot-tag">天赋树珠宝</span>
      <span class="item-meta">${esc(tags.join(' · '))}</span>
    </div>
    <div class="item-name">${esc(title)}</div>
    ${modsHtml ? `<ul class="mod-list">${modsHtml}</ul>` : '<div class="muted">无显式词缀</div>'}
  </article>`;
}

/**
 * Render a completely self-contained, offline-readable HTML report mirroring
 * all 6 Copilot views (角色 / 诊断缺口 / 参考系 / 待办 / 装备与技能 / 采购与估价),
 * plus a one-click "全部展开" mode for easy scrolling/printing.
 * Safe to share: omits POESESSID, local paths, and private stash tabs.
 */
export function renderShareableReportHtml(
  state: CopilotDashboardState,
  opts?: { exportedAt?: string }
): string {
  const {
    snapshot,
    report,
    activeGoal,
    todos,
    treeScan,
    dossier,
    pinnedBenchmark,
    pobSupplement,
    shoppingList,
    annotations
  } = state;
  const exportedAt =
    opts?.exportedAt ?? new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const char = snapshot.character;
  const pob = report.pobCalc?.metrics ?? null;
  const openTodos = todos.filter((t) => t.status === 'open');
  const doneTodos = todos.filter((t) => t.status === 'done');

  // Top KPI strip
  const kpis: Array<{ label: string; value: string; sub?: string }> = [];
  if (pob) {
    kpis.push({
      label: pob.isMinion ? '召唤总 DPS (PoB)' : '主技能 DPS (PoB)',
      value: fmtNum(pob.primaryDps, 1),
      sub: pob.primaryDpsSource
    });
    kpis.push({
      label: '有效血池 EHP',
      value: fmtNum(pob.defence.totalEhp),
      sub: `物承伤 ${fmtNum(pob.defence.physMaxHit)}`
    });
    kpis.push({
      label: '生命 / 能量护盾 / 魔力',
      value: `${fmtNum(pob.defence.life)} / ${fmtNum(pob.defence.energyShield)}`,
      sub: `魔力 ${fmtNum(pob.defence.mana)}${pob.defence.spellSuppressionChance ? ` · 法压 ${pob.defence.spellSuppressionChance}%` : ''}`
    });
    kpis.push({
      label: '格挡 / 护甲 / 闪避',
      value: `${pob.defence.blockChance}% / ${pob.defence.spellBlockChance}%`,
      sub: `护甲 ${fmtNum(pob.defence.armour)} · 闪避 ${fmtNum(pob.defence.evasion)}`
    });
  } else {
    kpis.push({
      label: '角色等级',
      value: `Lv ${char.level}`,
      sub: `${char.className} · ${char.league ?? '未标注赛季'}`
    });
    kpis.push({
      label: '已配置天赋点',
      value: `${snapshot.passives.nodeCount ?? '—'}`,
      sub: `珠宝 ${snapshot.jewels?.length ?? snapshot.passives.treeJewelCount ?? 0} 颗`
    });
  }
  kpis.push({
    label: '诊断 / 待办',
    value: `${report.summary.red} 红 / ${report.summary.yellow} 黄`,
    sub: `${report.summary.green} 达标 · ${openTodos.length} 条待办未完成`
  });

  const kpiHtml = kpis
    .map(
      (k) => `<div class="kpi">
        <div class="kpi-label">${esc(k.label)}</div>
        <div class="kpi-val">${esc(k.value)}</div>
        ${k.sub ? `<div class="kpi-sub">${esc(k.sub)}</div>` : ''}
      </div>`
    )
    .join('');

  // Resistances strip
  const resHtml = report.resistances
    .map((r) => {
      const pct = Math.max(0, Math.min(100, Math.round(((r.current + 60) / (r.cap + 60)) * 100)));
      const cls = r.severity === 'red' ? 'res-red' : r.severity === 'yellow' ? 'res-yellow' : 'res-green';
      const deltaTxt = r.delta < 0 ? `缺 ${Math.abs(r.delta)}%` : r.delta > 0 ? `+${r.delta}%` : '满抗';
      return `<div class="res-card ${cls}">
        <div class="res-top">
          <span>${esc(r.label)}</span>
          <strong>${r.current}% <small>/ ${r.cap}% (${esc(deltaTxt)})</small></strong>
        </div>
        <div class="res-bar"><div class="res-fill" style="width:${pct}%"></div></div>
        <div class="res-src">${r.source === 'pob_calc' ? 'PoB 实算' : r.source === 'verified_snapshot' ? '校准面板' : '装备估算'}</div>
      </div>`;
    })
    .join('');

  // Tab 1: 角色 (PoB full offence/defence breakdown + supplements + mechanics notes)
  let pobDetailHtml = '<div class="empty">当前快照暂无 PoB 实算数据。</div>';
  if (pob) {
    const offRows: Array<[string, string]> = [
      ['主口径 DPS', `${fmtNum(pob.primaryDps, 1)} (${pob.primaryDpsSource})`],
      ['Full DPS / Combined DPS', `${fmtNum(pob.offence.fullDps, 1)} / ${fmtNum(pob.offence.combinedDps, 1)}`],
      ['击中 / 持续伤害 DPS', `${fmtNum(pob.offence.totalDps, 1)} / ${fmtNum(pob.offence.totalDotDps, 1)}`],
      ['攻击/施法速度', pob.offence.speed != null ? `${pob.offence.speed.toFixed(2)} /s` : '—'],
      [
        '暴击率 / 暴击伤害',
        `${pob.offence.critChance != null ? `${pob.offence.critChance.toFixed(1)}%` : '—'} / ${pob.offence.critMultiplier != null ? `${Math.round(pob.offence.critMultiplier * 100)}%` : '—'}`
      ],
      ['命中率', pob.offence.hitChance != null ? `${pob.offence.hitChance.toFixed(1)}%` : '—']
    ];
    if (pob.offence.minion) {
      offRows.push([
        '召唤总 DPS / 中毒 DPS',
        `${fmtNum(pob.offence.minion.combinedDps, 1)} / ${fmtNum(pob.offence.minion.poisonDps, 1)}`
      ]);
      offRows.push([
        '召唤毒几率 / 叠层 / 生命',
        `${pob.offence.minion.poisonChance ?? '—'}% / ${pob.offence.minion.poisonStacks ?? '—'} / ${fmtNum(pob.offence.minion.life)}`
      ]);
    }
    const defRows: Array<[string, string]> = [
      ['有效血池 Total EHP', fmtNum(pob.defence.totalEhp)],
      [
        '生命 / 能量护盾 / 魔力',
        `${fmtNum(pob.defence.life)} / ${fmtNum(pob.defence.energyShield)} / ${fmtNum(pob.defence.mana)}`
      ],
      ['物理最大承伤 Phys MaxHit', fmtNum(pob.defence.physMaxHit)],
      [
        '火 / 冰 / 雷 / 混最大承伤',
        `${fmtNum(pob.defence.fireMaxHit)} / ${fmtNum(pob.defence.coldMaxHit)} / ${fmtNum(pob.defence.lightningMaxHit)} / ${fmtNum(pob.defence.chaosMaxHit)}`
      ],
      [
        '护甲 / 闪避 / 法术压制',
        `${fmtNum(pob.defence.armour)} / ${fmtNum(pob.defence.evasion)} / ${pob.defence.spellSuppressionChance}%`
      ],
      [
        '攻击格挡 / 法术格挡 / 移速',
        `${pob.defence.blockChance}% / ${pob.defence.spellBlockChance}% / ${pob.defence.movementSpeedMod != null ? `${Math.round((pob.defence.movementSpeedMod - 1) * 100)}%` : '—'}`
      ]
    ];
    pobDetailHtml = `<div class="two-col">
      <div class="sub-box">
        <h4>进攻指标（PoB 实算）</h4>
        <dl class="kv">${offRows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      </div>
      <div class="sub-box">
        <h4>防御指标（PoB 实算）</h4>
        <dl class="kv">${defRows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      </div>
    </div>`;
  }

  let suppHtml = '';
  if (pobSupplement) {
    const lines: string[] = [];
    const specs = pobSupplement.entities?.spectres ?? [];
    const ag = pobSupplement.entities?.animateGuardian ?? [];
    const graft = pobSupplement.entities?.graftOrMerc ?? [];
    if (specs.length) lines.push(`<li><strong>灵体 (${specs.length})：</strong>${esc(specs.map((s) => s.name || s.id).join('、'))}</li>`);
    if (ag.length) lines.push(`<li><strong>幻化守卫 (${ag.length})：</strong>${esc(ag.map((a) => `${a.slot}: ${a.name || '自定义'}`).join(' ｜ '))}</li>`);
    if (graft.length) {
      lines.push(
        `<li><strong>柳条人 / 脏器 (${graft.length})：</strong>${esc(
          graft
            .map((g) => (typeof g === 'string' ? g : `[${g.slot}] ${g.name}${g.modSummary ? ` (${g.modSummary})` : ''}`))
            .join(' ； ')
        )}</li>`
      );
    }
    if (pobSupplement.entities?.pantheon) {
      lines.push(`<li><strong>万神殿：</strong>${esc(pobSupplement.entities.pantheon)}</li>`);
    }
    if (pobSupplement.customMods?.length) {
      lines.push(`<li><strong>PoB 自定义词缀 (${pobSupplement.customMods.length})：</strong><div class="pre-detail">${esc(pobSupplement.customMods.join('\n'))}</div></li>`);
    }
    if (lines.length) {
      suppHtml = `<section class="sec"><h2>角色扩展配置（灵体 / 守卫 / 自定义词缀）</h2><ul class="notes-list">${lines.join('')}</ul></section>`;
    }
  }

  const mechanicsHtml = (activeGoal.mechanicsNotes ?? []).map((n) => `<li>${esc(n)}</li>`).join('');

  // Tab 2: 诊断缺口 + 天赋扫描
  const gapsHtml =
    report.gaps.length > 0
      ? report.gaps
          .map(
            (g) => `<div class="gap-card gap-${g.severity}">
              <div class="gap-head">${sevBadge(g.severity)} <strong>${esc(g.title)}</strong> <span class="muted">[${esc(g.category)}]</span></div>
              ${g.summary ? `<div class="gap-summary">${esc(g.summary)}</div>` : ''}
              <div class="gap-action">建议：${esc(g.suggestedAction)}</div>
              ${
                g.evidence && g.evidence.length > 0
                  ? `<div class="gap-ev">${g.evidence.map((e) => `<span>• ${esc(e)}</span>`).join('')}</div>`
                  : ''
              }
            </div>`
          )
          .join('')
      : '<div class="empty">当前硬规则检查无红/黄灯缺口。</div>';

  let treeHtml = '<div class="empty">尚未生成 PoB 天赋扫描数据。</div>';
  if (treeScan?.scan) {
    const adds = treeScan.scan.topAddNodes
      .slice(0, 10)
      .map(
        (n, idx) => `<tr>
          <td>${idx + 1}</td>
          <td><strong>【${esc(n.nameCn)}】</strong><div class="muted">${esc(n.nameEn)}</div></td>
          <td>${n.points} 点<div class="muted">${esc(n.path.map((p) => p.nameCn).join(' → '))}</div></td>
          <td class="${n.delta.totalEhp >= 0 ? 'pos' : 'neg'}">${n.delta.totalEhp >= 0 ? '+' : ''}${fmtNum(n.delta.totalEhp)}${n.delta.totalEhpPct != null ? ` (${n.delta.totalEhpPct >= 0 ? '+' : ''}${n.delta.totalEhpPct}%)` : ''}</td>
          <td class="${(n.delta.primaryDpsPct ?? 0) >= 0 ? 'pos' : 'neg'}">${n.delta.primaryDpsPct != null ? `${n.delta.primaryDpsPct >= 0 ? '+' : ''}${n.delta.primaryDpsPct}%` : '0%'}</td>
          <td>${n.delta.physMaxHit >= 0 ? '+' : ''}${fmtNum(n.delta.physMaxHit)}</td>
        </tr>`
      )
      .join('');

    const stubs = treeScan.scan.lowValueAllocated
      .slice(0, 8)
      .map(
        (r) => `<li>
          <span class="badge ${r.isDeadEndStub ? 'badge-yellow' : 'badge-info'}">${r.isDeadEndStub ? '死胡同' : '叶子点'} · 可退 ${r.refundPoints} 点</span>
          <strong>${esc(r.nodes.map((x) => x.nameCn).join(' + '))}</strong>
          <span class="muted">ΔEHP ${fmtNum(r.delta.totalEhp)} · ΔDPS ${r.delta.primaryDpsPct != null ? `${r.delta.primaryDpsPct}%` : '0%'}</span>
        </li>`
      )
      .join('');

    const utilityMasteries = (treeScan.scan.utilityMasteries ?? [])
      .slice(0, 6)
      .map((u) => `<li><strong>${esc(u.nameCn)}</strong>（${u.points} 点）：${esc((u.statsCn?.length ? u.statsCn : u.statsEn).join('；'))}</li>`)
      .join('');

    const nearbySockets = (treeScan.scan.nearbySockets ?? [])
      .slice(0, 5)
      .map((s) => `<li><strong>${esc(s.nameCn)}</strong>（${s.points} 点）：${esc(s.path.map((p) => p.nameCn).join(' → '))}</li>`)
      .join('');

    treeHtml = `
      <div class="muted" style="margin-bottom:8px;">排序：${esc(treeScan.sortBy)} · 步数 ≤ ${treeScan.maxDist} · 译名：官方简体中文 (PoeCharm zh-rCN)</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>#</th><th>推荐节点</th><th>步数与路径</th><th>ΔEHP</th><th>ΔDPS</th><th>Δ物承伤</th></tr></thead>
          <tbody>${adds}</tbody>
        </table>
      </div>
      ${stubs ? `<h4 class="sub-h">可退低效 / 死胡同节点</h4><ul class="stub-list">${stubs}</ul>` : ''}
      ${utilityMasteries ? `<h4 class="sub-h">附近机制专精</h4><ul class="stub-list">${utilityMasteries}</ul>` : ''}
      ${nearbySockets ? `<h4 class="sub-h">附近未点珠宝槽</h4><ul class="stub-list">${nearbySockets}</ul>` : ''}
    `;
  }

  // Tab 3: 参考系 + 决策备忘 + 构筑策略
  const dossierHtml =
    dossier && (dossier.direction || dossier.stageNote || dossier.decisions.length > 0)
      ? `<div class="sub-box">
          ${dossier.direction ? `<div><strong>当前主线方向：</strong>${esc(dossier.direction)}</div>` : ''}
          ${dossier.stageNote ? `<div class="muted" style="margin-top:4px;">阶段备注：${esc(dossier.stageNote)}</div>` : ''}
          ${
            dossier.decisions.length > 0
              ? `<ul class="notes-list" style="margin-top:8px;">${dossier.decisions
                  .map((d) => `<li><span class="badge badge-info">${esc(d.topic)}</span> ${esc(d.summary)}</li>`)
                  .join('')}</ul>`
              : ''
          }
        </div>`
      : '<div class="empty">暂无记录的全局决策备忘。</div>';

  const benchmarkHtml = pinnedBenchmark
    ? `<div class="sub-box">
        <div><span class="badge badge-green">已锁定主参考路线</span> <strong>${esc(pinnedBenchmark.benchmarkTitle)}</strong></div>
        ${pinnedBenchmark.itemSetTitle ? `<div class="muted" style="margin-top:4px;">当前对标阶段：${esc(pinnedBenchmark.itemSetTitle)}</div>` : ''}
        ${pinnedBenchmark.reason ? `<div style="margin-top:4px;">选择理由：${esc(pinnedBenchmark.reason)}</div>` : ''}
      </div>`
    : '<div class="empty">尚未锁定外部参考系（PoB / poe.ninja 对标路线）；当前以构筑目标基线为准。</div>';

  const strategyNotesHtml = (activeGoal.strategy.notes ?? []).map((n) => `<li>${esc(n)}</li>`).join('');

  // Tab 4: 待办 + 升级路线
  const todoHtml =
    todos.length > 0
      ? `<div class="todo-cards">
          ${openTodos
            .map(
              (t) => `<article class="todo-card todo-${t.priority.toLowerCase()}">
                <div class="todo-head">
                  ${prioBadge(t.priority)}
                  <span class="badge badge-info">${esc(t.category)}</span>
                  <strong>${esc(t.title)}</strong>
                </div>
                ${t.detail ? `<div class="pre-detail">${esc(t.detail)}</div>` : ''}
                <div class="muted" style="margin-top:6px;">绑定快照：${esc(t.boundSnapshotId)}${t.gapCode ? ` · 缺口码 ${esc(t.gapCode)}` : ''}</div>
              </article>`
            )
            .join('')}
          ${
            doneTodos.length > 0
              ? `<details class="done-box"><summary>已完成待办（${doneTodos.length} 条）</summary><ul class="todo-list">${doneTodos
                  .map(
                    (t) => `<li class="todo-done"><span class="badge badge-green">完成</span> <s>${esc(t.title)}</s>${t.verifiedSnapshotId ? ` <span class="muted">(${esc(t.verifiedSnapshotId)})</span>` : ''}</li>`
                  )
                  .join('')}</ul></details>`
              : ''
          }
        </div>`
      : '<div class="empty">暂无待办记录。</div>';

  const roadmapHtml =
    report.roadmap.length > 0
      ? report.roadmap
          .map(
            (r) => `<div class="road-card">
              <div class="road-head">
                ${prioBadge(r.priority)}
                <strong>${esc(r.title)}</strong>
                <span class="muted">${esc(r.estimatedCost)} · ${r.craftOrBuy === 'buy' ? '直购' : r.craftOrBuy === 'craft' ? '自制' : '自刷'}</span>
              </div>
              <div class="muted">${esc(r.rationale)}</div>
            </div>`
          )
          .join('')
      : '<div class="empty">暂无已编排的升级路线。</div>';

  // Tab 5: 装备与技能 (Equipment + Skill groups summary + Flasks + Jewels)
  const skillsBySlot = new Map<string, NormalizedSkill[]>();
  for (const sk of snapshot.skills ?? []) {
    const key = sk.slot ?? '';
    const list = skillsBySlot.get(key) ?? [];
    list.push(sk);
    skillsBySlot.set(key, list);
  }
  const gearItems = snapshot.equipment
    .filter((i) => (i.slot ?? '') !== 'Flask')
    .slice()
    .sort((a, b) => {
      const ia = SLOT_ORDER.indexOf(a.slot ?? '');
      const ib = SLOT_ORDER.indexOf(b.slot ?? '');
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  const flaskItems = snapshot.equipment.filter((i) => (i.slot ?? '') === 'Flask');
  const treeJewels = snapshot.jewels ?? [];

  const gearGridHtml = gearItems
    .map((it) => renderItemCard(it, skillsBySlot.get(it.slot ?? '') ?? [], annotations?.[it.itemKey]))
    .join('');
  const flaskGridHtml = flaskItems
    .map((it) => renderItemCard(it, [], annotations?.[it.itemKey]))
    .join('');
  const jewelGridHtml = treeJewels.map((j: NormalizedJewel) => renderJewelCard(j)).join('');

  const skillSummaryRows = [...skillsBySlot.entries()]
    .map(([slot, list]) => {
      const label = SLOT_LABEL[slot] ?? (slot || '未标注部位');
      const pills = list
        .map((g) => `<span class="${g.support ? 'gem-pill gem-sup' : 'gem-pill gem-act'}">${esc(g.typeLine || g.name)} <b>${g.level ?? '?'}/${g.quality ?? 0}%</b></span>`)
        .join(' ');
      return `<tr><td><strong>${esc(label)}</strong></td><td><div class="gem-row" style="margin:0;padding:0;border:none;">${pills}</div></td></tr>`;
    })
    .join('');

  // Tab 6: 采购清单与装备估价贴标（脱敏，不含私密仓库）
  const shopItems = shoppingList ?? [];
  const shopHtml =
    shopItems.length > 0
      ? shopItems
          .map(
            (s) => `<div class="road-card">
              <div class="road-head">
                ${prioBadge(s.priority)}
                <span class="badge ${s.status === 'bought' ? 'badge-green' : 'badge-info'}">${s.status === 'bought' ? '已购入' : '盯盘中'}</span>
                <strong>${esc(s.title)}</strong>
                ${s.targetBudget ? `<span class="muted">预算：${esc(s.targetBudget)}</span>` : ''}
              </div>
              ${s.note ? `<div class="muted">${esc(s.note)}</div>` : ''}
              ${s.lastQuote ? `<div style="margin-top:4px;font-size:12px;">最近报价：${esc(s.lastQuote.summaryText)}（${s.lastQuote.total} 条）</div>` : ''}
            </div>`
          )
          .join('')
      : '<div class="empty">当前角色尚未添加采购盯盘清单。</div>';

  const annotatedGear = gearItems
    .map((it) => ({ it, ann: annotations?.[it.itemKey] }))
    .filter((x) => x.ann && (x.ann.market?.price != null || x.ann.build?.reason));
  const annSummaryHtml =
    annotatedGear.length > 0
      ? `<ul class="notes-list">${annotatedGear
          .map(
            ({ it, ann }) =>
              `<li><strong>${esc(SLOT_LABEL[it.slot ?? ''] ?? it.slot ?? '')} · ${esc(it.name || it.typeLine)}</strong>：${esc(
                [
                  ann?.market?.price != null ? `行情 ${ann.market.price} ${ann.market.currency ?? ''}`.trim() : null,
                  ann?.build?.reason ?? null
                ]
                  .filter(Boolean)
                  .join(' ｜ ')
              )}</li>`
          )
          .join('')}</ul>`
      : '<div class="empty">当前装备暂无已保存的估价或贴标记录。</div>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(char.name)} (Lv${char.level} ${esc(char.className)}) — PoE Build 完整诊断分享页</title>
<style>
  :root {
    --bg:#111419; --card:#181d25; --card2:#1f2631; --fg:#eceff4; --fg2:#9aa7b8;
    --border:#2a3240; --accent:#60a5fa; --red:#f87171; --yellow:#fbbf24; --green:#34d399;
    --unique:#d97736; --rare:#facc15; --magic:#7aa8ff;
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; }
  .wrap { max-width:1120px; margin:0 auto; padding:20px 16px 52px; }
  .hero { background:linear-gradient(135deg,#192130,#151922); border:1px solid var(--border); border-radius:12px; padding:18px 20px; margin-bottom:14px; }
  .hero-top { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start; }
  .hero h1 { margin:4px 0; font-size:21px; letter-spacing:.2px; }
  .hero-sub { color:var(--fg2); font-size:12.5px; }
  .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11.5px; background:rgba(96,165,250,.14); color:var(--accent); border:1px solid rgba(96,165,250,.28); margin-right:6px; }
  .kpi-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:10px; margin-top:14px; }
  .kpi { background:var(--card); border:1px solid var(--border); border-radius:8px; padding:10px 12px; }
  .kpi-label { font-size:11.5px; color:var(--fg2); }
  .kpi-val { font-size:18px; font-weight:700; margin:2px 0; }
  .kpi-sub { font-size:11px; color:var(--fg2); }
  .res-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:10px; margin-bottom:14px; }
  .res-card { background:var(--card); border:1px solid var(--border); border-radius:8px; padding:10px 12px; }
  .res-top { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:6px; }
  .res-top small { font-weight:400; color:var(--fg2); }
  .res-bar { height:6px; background:#252c38; border-radius:999px; overflow:hidden; }
  .res-fill { height:100%; border-radius:999px; }
  .res-green .res-fill { background:var(--green); }
  .res-yellow .res-fill { background:var(--yellow); }
  .res-red .res-fill { background:var(--red); }
  .res-src { font-size:11px; color:var(--fg2); margin-top:4px; }
  .nav-bar { display:flex; justify-content:space-between; align-items:center; gap:8px; border-bottom:1px solid var(--border); margin:16px 0 14px; flex-wrap:wrap; }
  .tabs { display:flex; gap:4px; flex-wrap:wrap; }
  .tab-btn { border:none; background:transparent; color:var(--fg2); padding:8px 13px; cursor:pointer; font-size:13px; font-weight:600; border-bottom:2px solid transparent; }
  .tab-btn.active { color:var(--accent); border-bottom-color:var(--accent); }
  .expand-btn { border:1px solid var(--border); background:var(--card2); color:var(--fg); padding:5px 10px; border-radius:6px; cursor:pointer; font-size:12px; margin-bottom:6px; }
  .expand-btn.active { border-color:var(--accent); color:var(--accent); }
  .pane { display:none; }
  .pane.active { display:block; }
  body.show-all .pane { display:block; margin-bottom:18px; }
  .pane-banner { display:none; font-size:12px; font-weight:700; color:var(--accent); text-transform:uppercase; letter-spacing:.5px; margin:18px 0 8px; }
  body.show-all .pane-banner { display:block; }
  .sec { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:14px 16px; margin-bottom:14px; }
  .sec h2 { margin:0 0 10px; font-size:15px; border-bottom:1px solid var(--border); padding-bottom:6px; }
  .sub-h { margin:14px 0 8px; font-size:13.5px; color:var(--fg2); }
  .two-col { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:12px; }
  .sub-box { background:var(--card2); border:1px solid var(--border); border-radius:8px; padding:12px 14px; }
  .sub-box h4 { margin:0 0 8px; font-size:13px; color:var(--accent); }
  .kv { margin:0; }
  .kv > div { display:flex; justify-content:space-between; gap:10px; padding:4px 0; border-bottom:1px dashed rgba(255,255,255,.06); font-size:12.5px; }
  .kv dt { color:var(--fg2); }
  .kv dd { margin:0; font-weight:600; text-align:right; }
  .badge { display:inline-block; padding:1px 7px; border-radius:4px; font-size:11px; font-weight:600; margin-right:4px; }
  .badge-red { background:rgba(248,113,113,.16); color:var(--red); }
  .badge-yellow { background:rgba(251,191,36,.16); color:var(--yellow); }
  .badge-green { background:rgba(52,211,153,.16); color:var(--green); }
  .badge-info { background:rgba(96,165,250,.16); color:var(--accent); }
  .gap-card { background:var(--card2); border-left:3px solid var(--border); border-radius:6px; padding:10px 12px; margin-bottom:8px; }
  .gap-red { border-left-color:var(--red); }
  .gap-yellow { border-left-color:var(--yellow); }
  .gap-green { border-left-color:var(--green); }
  .gap-summary { color:var(--fg2); font-size:12.5px; margin-top:4px; }
  .gap-action { margin-top:4px; font-size:13px; }
  .gap-ev { display:flex; flex-direction:column; gap:2px; margin-top:5px; font-size:11.5px; color:var(--fg2); }
  .table-wrap { overflow-x:auto; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
  th { color:var(--fg2); font-weight:600; }
  .pos { color:var(--green); font-weight:600; }
  .neg { color:var(--red); }
  .stub-list, .todo-list, .notes-list { margin:0; padding-left:18px; }
  .stub-list li, .todo-list li, .notes-list li { margin-bottom:6px; }
  .todo-cards { display:flex; flex-direction:column; gap:10px; }
  .todo-card { background:var(--card2); border:1px solid var(--border); border-left:3px solid var(--accent); border-radius:8px; padding:12px 14px; }
  .todo-p0 { border-left-color:var(--red); }
  .todo-p1 { border-left-color:var(--yellow); }
  .todo-head { display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin-bottom:6px; }
  .pre-detail { white-space:pre-line; font-size:12.5px; color:#d7dfeb; background:rgba(0,0,0,.22); border-radius:6px; padding:8px 10px; margin-top:6px; line-height:1.6; }
  .done-box { margin-top:10px; padding:8px 10px; background:var(--card2); border-radius:6px; }
  .done-box summary { cursor:pointer; color:var(--fg2); font-size:12.5px; }
  .todo-done { opacity:.65; margin-top:6px; }
  .item-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(310px,1fr)); gap:10px; }
  .item-card { background:var(--card2); border:1px solid var(--border); border-top:3px solid var(--border); border-radius:8px; padding:10px 12px; }
  .rar-unique { border-top-color:var(--unique); }
  .rar-rare { border-top-color:var(--rare); }
  .rar-magic { border-top-color:var(--magic); }
  .item-head { display:flex; justify-content:space-between; gap:8px; font-size:11px; color:var(--fg2); margin-bottom:3px; }
  .slot-tag { font-weight:700; color:var(--fg); }
  .item-name { font-weight:700; font-size:13.5px; margin-bottom:6px; }
  .rar-unique .item-name { color:var(--unique); }
  .rar-rare .item-name { color:var(--rare); }
  .rar-magic .item-name { color:var(--magic); }
  .mod-list { margin:0; padding-left:16px; font-size:12px; color:#d2dae6; }
  .mod-list li { margin-bottom:2px; }
  .gem-row { display:flex; flex-wrap:wrap; gap:4px; margin-top:8px; padding-top:6px; border-top:1px dashed var(--border); }
  .gem-pill { font-size:11px; padding:2px 6px; border-radius:4px; background:#141820; border:1px solid var(--border); }
  .gem-act { border-color:rgba(96,165,250,.45); color:#bfdbfe; }
  .gem-sup { color:#c7d2fe; }
  .ann-line { margin-top:6px; padding-top:5px; border-top:1px dashed var(--border); font-size:11.5px; color:var(--yellow); }
  .road-card { background:var(--card2); border:1px solid var(--border); border-radius:6px; padding:10px 12px; margin-bottom:8px; }
  .road-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:4px; }
  .muted { color:var(--fg2); font-size:12px; }
  .empty { color:var(--fg2); font-style:italic; padding:6px 0; }
  footer { text-align:center; color:var(--fg2); font-size:11.5px; margin-top:24px; }
  @media print { .nav-bar { display:none; } .pane { display:block !important; } .pane-banner { display:block !important; } }
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div class="hero-top">
      <div>
        <div>
          <span class="pill">${esc(state.game.toUpperCase())}</span>
          <span class="pill">${esc(char.league ?? activeGoal.league ?? '未标注赛季')}</span>
          <span class="pill">快照 ${esc(snapshot.snapshotId)}</span>
        </div>
        <h1>${esc(char.name)} · Lv${char.level} ${esc(char.className)}</h1>
        <div class="hero-sub">${esc(activeGoal.title)} — ${esc(activeGoal.archetype)}</div>
      </div>
      <div class="muted" style="text-align:right;">
        导出时间：${esc(exportedAt)}<br />
        ${pinnedBenchmark ? `参考路线：${esc(pinnedBenchmark.benchmarkTitle)}` : `目标内容：${esc(activeGoal.strategy.contentTarget)}`}
      </div>
    </div>
    <div class="kpi-grid">${kpiHtml}</div>
  </header>

  <section class="res-grid">${resHtml}</section>

  <div class="nav-bar">
    <nav class="tabs" role="tablist">
      <button class="tab-btn active" data-tab="character">角色总览</button>
      <button class="tab-btn" data-tab="diagnostics">诊断与天赋 (${report.summary.red}红/${report.summary.yellow}黄)</button>
      <button class="tab-btn" data-tab="todos">待办与路线 (${openTodos.length})</button>
      <button class="tab-btn" data-tab="gear">装备与技能 (${gearItems.length}件/${flaskItems.length}药/${treeJewels.length}珠)</button>
      <button class="tab-btn" data-tab="benchmark">参考系与决策</button>
      <button class="tab-btn" data-tab="market">采购与估价 (${shopItems.length})</button>
    </nav>
    <button type="button" class="expand-btn" id="toggle-all-btn">一页展开全部</button>
  </div>

  <div id="pane-character" class="pane active">
    <div class="pane-banner">一、角色总览</div>
    <section class="sec">
      <h2>PoB 完整攻防指标</h2>
      ${pobDetailHtml}
    </section>
    ${suppHtml}
    ${mechanicsHtml ? `<section class="sec"><h2>构筑核心机制笔记</h2><ul class="notes-list">${mechanicsHtml}</ul></section>` : ''}
  </div>

  <div id="pane-diagnostics" class="pane">
    <div class="pane-banner">二、诊断缺口与天赋树建议</div>
    <section class="sec">
      <h2>硬规则诊断缺口</h2>
      ${gapsHtml}
    </section>
    <section class="sec">
      <h2>PoB 天赋树扫描建议（官方简中）</h2>
      ${treeHtml}
    </section>
  </div>

  <div id="pane-todos" class="pane">
    <div class="pane-banner">三、待办清单与升级路线</div>
    <section class="sec">
      <h2>可执行待办清单 TODO（${openTodos.length} 未完成 / ${doneTodos.length} 已完成）</h2>
      ${todoHtml}
    </section>
    <section class="sec">
      <h2>升级路线 Roadmap</h2>
      ${roadmapHtml}
    </section>
  </div>

  <div id="pane-gear" class="pane">
    <div class="pane-banner">四、全身装备、技能与珠宝</div>
    <section class="sec">
      <h2>全身装备与镶嵌宝石</h2>
      <div class="item-grid">${gearGridHtml}</div>
    </section>
    ${skillSummaryRows ? `<section class="sec"><h2>全技能连接一览</h2><div class="table-wrap"><table><thead><tr><th style="width:120px;">部位</th><th>技能组合（等级/品质）</th></tr></thead><tbody>${skillSummaryRows}</tbody></table></div></section>` : ''}
    ${flaskGridHtml ? `<section class="sec"><h2>药剂配置</h2><div class="item-grid">${flaskGridHtml}</div></section>` : ''}
    ${jewelGridHtml ? `<section class="sec"><h2>天赋树珠宝</h2><div class="item-grid">${jewelGridHtml}</div></section>` : ''}
  </div>

  <div id="pane-benchmark" class="pane">
    <div class="pane-banner">五、参考系与决策备忘</div>
    <section class="sec">
      <h2>锁定主参考路线</h2>
      ${benchmarkHtml}
    </section>
    <section class="sec">
      <h2>角色全局方向与决策备忘（Dossier）</h2>
      ${dossierHtml}
    </section>
    <section class="sec">
      <h2>构筑策略设定</h2>
      <div class="sub-box">
        <div><strong>预算档位：</strong>${esc(activeGoal.strategy.budgetTier)} ｜ <strong>目标内容：</strong>${esc(activeGoal.strategy.contentTarget)} ｜ <strong>偏好：</strong>${esc(activeGoal.strategy.survivalVsDps)} / ${esc(activeGoal.strategy.craftPreference)}</div>
        ${strategyNotesHtml ? `<ul class="notes-list" style="margin-top:8px;">${strategyNotesHtml}</ul>` : ''}
      </div>
    </section>
  </div>

  <div id="pane-market" class="pane">
    <div class="pane-banner">六、采购清单与装备估价</div>
    <section class="sec">
      <h2>目标采购清单（Shopping List）</h2>
      ${shopHtml}
    </section>
    <section class="sec">
      <h2>已保存的装备估价 / 贴标记录</h2>
      ${annSummaryHtml}
    </section>
  </div>

  <footer>由 PoE Build Copilot 生成 · 单文件离线分享页（覆盖全 6 视图；已脱敏，不含登录凭证、私密仓库与实时摊位）</footer>
</div>
<script>
  var tabBtns = document.querySelectorAll('.tab-btn');
  var panes = document.querySelectorAll('.pane');
  var toggleAllBtn = document.getElementById('toggle-all-btn');
  tabBtns.forEach(function(btn){
    btn.addEventListener('click', function(){
      document.body.classList.remove('show-all');
      if (toggleAllBtn) { toggleAllBtn.classList.remove('active'); toggleAllBtn.textContent = '一页展开全部'; }
      var id = btn.getAttribute('data-tab');
      tabBtns.forEach(function(b){ b.classList.remove('active'); });
      panes.forEach(function(p){ p.classList.remove('active'); });
      btn.classList.add('active');
      var target = document.getElementById('pane-' + id);
      if (target) target.classList.add('active');
    });
  });
  if (toggleAllBtn) {
    toggleAllBtn.addEventListener('click', function(){
      var on = document.body.classList.toggle('show-all');
      toggleAllBtn.classList.toggle('active', on);
      toggleAllBtn.textContent = on ? '恢复分页签视图' : '一页展开全部';
    });
  }
</script>
</body>
</html>`;
}
