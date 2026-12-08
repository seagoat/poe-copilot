import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CharacterDossierStore } from '../dossier-store.js';

test('CharacterDossierStore persists structured proposal evaluations and auto-synthesizes summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-dossier-'));
  try {
    const store = new CharacterDossierStore(dir);
    const { note } = store.upsertDecision('poe1', '叁翼丝瓜', {
      topic: '自制 +1/+1 召集法杖',
      verdict: 'rejected',
      problem: '主手武器缺少 +2 技能等级',
      proposal: '用 4 孔共振器（腐蚀+锯齿+金属+颤抖）自制 +1/+1 召集法杖',
      benefit: 'PoB 实算 ΔDPS +16.4%',
      cost: '4孔共振器单次 5-7D，成品市集 14-15D（2026-12-06）',
      reason: '自制期望成本高于直买成品，且出货方差极大',
      revisitWhen: '成品涨破 25D 或 4 孔共振器跌破 2D',
      snapshotId: '20261206-120000'
    });

    assert.equal(note.verdict, 'rejected');
    assert.equal(note.problem, '主手武器缺少 +2 技能等级');
    assert.match(note.summary, /4 孔共振器/);
    assert.match(note.summary, /ΔDPS \+16\.4%/);

    const loaded = store.get('poe1', '叁翼丝瓜');
    assert.ok(loaded);
    assert.equal(loaded.decisions.length, 1);
    assert.equal(loaded.decisions[0].verdict, 'rejected');
    assert.equal(loaded.decisions[0].revisitWhen, '成品涨破 25D 或 4 孔共振器跌破 2D');

    // Updating by topic preserves id and updates verdict cleanly
    const updated = store.upsertDecision('poe1', '叁翼丝瓜', {
      topic: '自制 +1/+1 召集法杖',
      verdict: 'deferred',
      reason: '先攒够 15D 直买成品'
    });
    assert.equal(updated.note.id, note.id);
    assert.equal(updated.note.verdict, 'deferred');
    assert.equal(updated.note.benefit, 'PoB 实算 ΔDPS +16.4%');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
