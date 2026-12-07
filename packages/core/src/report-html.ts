import type {
  CopilotDashboardState,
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
  'Belt'
];

const SLOT_LABEL: Record<string, string> = {
  Weapon: '主手武器',
  Offhand: '副手/盾牌',
  Weapon2: '副手切换1',
  Offhand2: '副手切换2',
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

function renderItemCard(item: NormalizedItem, slotSkills: NormalizedSkill[] = []): string {
  const slotTitle = SLOT_LABEL[item.slot ?? ''] ?? item.slot ?? '部位';
  const title = [item.name, item.typeLine].filter(Boolean).join(' · ') || '未命名物品';
  const tags: string[] = [];
  if (item.ilvl) tags.push(`ilvl ${item.ilvl}`);
  if (item.links && item.links >= 4) tags.push(`${item.links}L`);
  if (item.sockets) tags.push(item.sockets);
  if (item.corrupted) tags.push('已腐化');

  const modsHtml = (item.modsText ?? [])
    .map((m: string) => `<li>${esc(m)}</li>`)
    .join('');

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
  </article>`;
}

function renderJewelCard(jewel: NormalizedJewel): string {
  const title = [jewel.name, jewel.typeLine].filter(Boolean).join(' · ') || '未命名珠宝';
  const tags: string[] = [];
  if (jewel.ilvl) tags.push(`ilvl ${jewel.ilvl}`);
  if (jewel.socketId) tags.push(`槽位 ${jewel.socketId}`);
  const modsHtml = (jewel.modsText ?? [])
    .map((m: string) => `<li>${esc(m)}</li>`)
    .join('');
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
 * Render a completely self-contained, offline-readable HTML report of the
 * character's sheet, PoB metrics, diagnostics, tree scan, gear/skills, and
 * upgrade roadmap. Safe to share: omits POESESSID, local paths, and stash items.
 */
export function renderShareableReportHtml(
  state: CopilotDashboardState,
  opts?: { exportedAt?: string }
): string {
  const { snapshot, report, activeGoal, todos, treeScan, dossier, pinnedBenchmark } = state;
  const exportedAt = opts?.exportedAt ?? new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const char = snapshot.character;
  const pob = report.pobCalc?.metrics ?? null;

  // KPI cards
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
      label: '格挡 / 闪避 / 护甲',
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
    label: '诊断状态',
    value: `${report.summary.red} 红 / ${report.summary.yellow} 黄`,
    sub: `${report.summary.green} 项达标 · 待办 ${todos.filter((t) => t.status === 'open').length} 未完成`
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

  // Resistances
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

  // Diagnostic gaps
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

  // Tree scan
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

    treeHtml = `
      <div class="muted" style="margin-bottom:8px;">排序：${esc(treeScan.sortBy)} · 步数 ≤ ${treeScan.maxDist} · 译名：官方简体中文 (PoeCharm zh-rCN)</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>#</th><th>推荐节点</th><th>步数与路径</th><th>ΔEHP</th><th>ΔDPS</th><th>Δ物承伤</th></tr></thead>
          <tbody>${adds}</tbody>
        </table>
      </div>
      ${stubs ? `<h4 class="sub-h">可退低效 / 死胡同节点</h4><ul class="stub-list">${stubs}</ul>` : ''}
    `;
  }

  // Equipment, flasks, jewels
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
    .map((it) => renderItemCard(it, skillsBySlot.get(it.slot ?? '') ?? []))
    .join('');
  const flaskGridHtml = flaskItems.map((it) => renderItemCard(it, [])).join('');
  const jewelGridHtml = treeJewels.map((j: NormalizedJewel) => renderJewelCard(j)).join('');

  // Roadmap & Todos & Notes
  const roadmapHtml =
    report.roadmap.length > 0
      ? report.roadmap
          .map(
            (r) => `<div class="road-card">
              <div class="road-head">
                <span class="badge ${r.priority === 'P0' ? 'badge-red' : r.priority === 'P1' ? 'badge-yellow' : 'badge-info'}">${esc(r.priority)}</span>
                <strong>${esc(r.title)}</strong>
                <span class="muted">${esc(r.estimatedCost)} · ${r.craftOrBuy === 'buy' ? '直购' : r.craftOrBuy === 'craft' ? '自制' : '自刷'}</span>
              </div>
              <div class="muted">${esc(r.rationale)}</div>
            </div>`
          )
          .join('')
      : '<div class="empty">暂无已编排的升级路线。</div>';

  const openTodos = todos.filter((t) => t.status === 'open');
  const doneTodos = todos.filter((t) => t.status === 'done');
  const todoHtml =
    todos.length > 0
      ? `<ul class="todo-list">
          ${openTodos
            .map(
              (t) => `<li><span class="badge ${t.priority === 'P0' ? 'badge-red' : t.priority === 'P1' ? 'badge-yellow' : 'badge-info'}">${esc(t.priority)}</span> <strong>${esc(t.title)}</strong>${t.detail ? `<div class="muted">${esc(t.detail)}</div>` : ''}</li>`
            )
            .join('')}
          ${doneTodos
            .map(
              (t) => `<li class="todo-done"><span class="badge badge-green">完成</span> <s>${esc(t.title)}</s></li>`
            )
            .join('')}
        </ul>`
      : '<div class="empty">暂无待办记录。</div>';

  const notesHtml = [
    ...(activeGoal.mechanicsNotes ?? []).map((n) => `<li>${esc(n)}</li>`),
    ...(dossier?.direction ? [`<li><strong>当前方向：</strong>${esc(dossier.direction)}</li>`] : []),
    ...(dossier?.stageNote ? [`<li><strong>阶段备注：</strong>${esc(dossier.stageNote)}</li>`] : []),
    ...(dossier?.decisions ?? []).slice(-6).map((d) => `<li><strong>[${esc(d.topic)}]</strong> ${esc(d.summary)}</li>`)
  ].join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(char.name)} (Lv${char.level} ${esc(char.className)}) — PoE Build 诊断分享页</title>
<style>
  :root {
    --bg:#111419; --card:#181d25; --card2:#1f2631; --fg:#eceff4; --fg2:#9aa7b8;
    --border:#2a3240; --accent:#60a5fa; --red:#f87171; --yellow:#fbbf24; --green:#34d399;
    --unique:#d97736; --rare:#facc15; --magic:#7aa8ff;
  }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; }
  .wrap { max-width:1100px; margin:0 auto; padding:20px 16px 48px; }
  .hero { background:linear-gradient(135deg,#192130,#151922); border:1px solid var(--border); border-radius:12px; padding:18px 20px; margin-bottom:14px; }
  .hero-top { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start; }
  .hero h1 { margin:0 0 4px; font-size:21px; letter-spacing:.2px; }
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
  .tabs { display:flex; gap:6px; border-bottom:1px solid var(--border); margin:16px 0 14px; flex-wrap:wrap; }
  .tab-btn { border:none; background:transparent; color:var(--fg2); padding:8px 14px; cursor:pointer; font-size:13.5px; font-weight:600; border-bottom:2px solid transparent; }
  .tab-btn.active { color:var(--accent); border-bottom-color:var(--accent); }
  .pane { display:none; }
  .pane.active { display:block; }
  .sec { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:14px 16px; margin-bottom:14px; }
  .sec h2 { margin:0 0 10px; font-size:15px; border-bottom:1px solid var(--border); padding-bottom:6px; }
  .sub-h { margin:14px 0 8px; font-size:13.5px; color:var(--fg2); }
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
  .todo-done { opacity:.6; }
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
  .road-card { background:var(--card2); border:1px solid var(--border); border-radius:6px; padding:10px 12px; margin-bottom:8px; }
  .road-head { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:4px; }
  .muted { color:var(--fg2); font-size:12px; }
  .empty { color:var(--fg2); font-style:italic; padding:8px 0; }
  footer { text-align:center; color:var(--fg2); font-size:11.5px; margin-top:24px; }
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
        ${pinnedBenchmark ? `参考路线：${esc(pinnedBenchmark.benchmarkTitle)}` : `策略：${esc(activeGoal.strategy.contentTarget)}`}
      </div>
    </div>
    <div class="kpi-grid">${kpiHtml}</div>
  </header>

  <section class="res-grid">${resHtml}</section>

  <nav class="tabs" role="tablist">
    <button class="tab-btn active" data-tab="diag">诊断与天赋建议</button>
    <button class="tab-btn" data-tab="gear">装备与技能 (${gearItems.length}件 / ${flaskItems.length}药 / ${treeJewels.length}珠)</button>
    <button class="tab-btn" data-tab="plan">升级路线与待办 (${openTodos.length})</button>
  </nav>

  <div id="pane-diag" class="pane active">
    <section class="sec">
      <h2>硬规则诊断缺口</h2>
      ${gapsHtml}
    </section>
    <section class="sec">
      <h2>PoB 天赋树扫描建议（官方简中）</h2>
      ${treeHtml}
    </section>
    ${notesHtml ? `<section class="sec"><h2>构筑机制与决策备忘</h2><ul class="notes-list">${notesHtml}</ul></section>` : ''}
  </div>

  <div id="pane-gear" class="pane">
    <section class="sec">
      <h2>全身装备与技能链接</h2>
      <div class="item-grid">${gearGridHtml}</div>
    </section>
    ${flaskGridHtml ? `<section class="sec"><h2>药剂配置</h2><div class="item-grid">${flaskGridHtml}</div></section>` : ''}
    ${jewelGridHtml ? `<section class="sec"><h2>天赋树珠宝</h2><div class="item-grid">${jewelGridHtml}</div></section>` : ''}
  </div>

  <div id="pane-plan" class="pane">
    <section class="sec">
      <h2>升级路线 Roadmap</h2>
      ${roadmapHtml}
    </section>
    <section class="sec">
      <h2>待办清单 TODO</h2>
      ${todoHtml}
    </section>
  </div>

  <footer>由 PoE Build Copilot 生成 · 单文件离线分享页（已脱敏，不含登录凭证与私密仓库）</footer>
</div>
<script>
  document.querySelectorAll('.tab-btn').forEach(function(btn){
    btn.addEventListener('click', function(){
      var id = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.remove('active'); });
      document.querySelectorAll('.pane').forEach(function(p){ p.classList.remove('active'); });
      btn.classList.add('active');
      var target = document.getElementById('pane-' + id);
      if (target) target.classList.add('active');
    });
  });
</script>
</body>
</html>`;
}
