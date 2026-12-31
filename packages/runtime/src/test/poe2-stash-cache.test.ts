import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadPoe2StashCache,
  mergePoe2ReaderResultIntoCache,
  savePoe2StashCache,
  sortPoe2CachedPages,
  type Poe2ReaderResult
} from '../poe2-reader.js';

test('PoE2 stash cache merges multi-page scans, preserves inventory, filters OCR noise, and sorts naturally', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-stash-cache-'));
  try {
    // 1. Single-page + inventory scan
    const singleRes: Poe2ReaderResult = {
      ok: true,
      generatedAt: '2026-12-31T20:00:00+08:00',
      profile: { name: '手柄模式', dist: 2.1 },
      stash: {
        page: '引路石-24',
        cols: 12,
        rows: 12,
        detected: 1,
        scanned: 1,
        missed: 0,
        items: [{ row: 0, col: 0, x: 100, y: 100, rarity: '稀有', name: '腐化之路', base: '引路石', ilvl: 80 }]
      },
      inventory: {
        cols: 12,
        rows: 5,
        detected: 1,
        scanned: 1,
        missed: 0,
        items: [{ row: 0, col: 0, x: 200, y: 200, rarity: '传奇', name: '华丽长剑', base: '长剑', ilvl: 78 }]
      }
    };
    const c1 = mergePoe2ReaderResultIntoCache(null, singleRes, 'current');
    assert.equal(c1.profile?.name, '手柄模式');
    assert.equal(Object.keys(c1.pages).length, 1);
    assert.equal(c1.inventory?.items.length, 1);

    // 2. AllPages scan (no inventory returned -> must keep previous inventory; garbage skipped names dropped)
    const allRes: Poe2ReaderResult = {
      ok: true,
      generatedAt: '2026-12-31T21:34:00+08:00',
      profile: { name: '键鼠模式', dist: 7.04 },
      pages: [
        { index: 0, name: '引路石', kind: 'special', skipped: true, reason: 'special/folder' },
        { index: 1, name: '0通', kind: 'special', skipped: true, reason: 'special/folder' },
        { index: 2, name: '是高9％', kind: 'special', skipped: true, reason: 'special/folder' },
        { index: 3, name: '30', kind: 'special', skipped: true, reason: 'special/folder' },
        {
          index: 4,
          name: '4',
          kind: 'normal',
          detected: 1,
          scanned: 1,
          missed: 0,
          items: [{ row: 0, col: 0, x: 60, y: 220, rarity: '稀有', name: '测试胸甲', base: '法衣', ilvl: 82 }]
        },
        {
          index: 5,
          name: '1',
          kind: 'normal',
          detected: 2,
          scanned: 2,
          missed: 0,
          items: [
            { row: 0, col: 0, x: 60, y: 220, rarity: '魔法', name: '迅捷之翡翠', base: '翡翠', ilvl: 75 },
            { row: 0, col: 1, x: 140, y: 220, rarity: '稀有', name: '烈焰之戒', base: '红玉戒指', ilvl: 81 }
          ]
        },
        { index: 6, name: '2', kind: 'normal', detected: 0, scanned: 0, missed: 0, items: [] }
      ]
    };
    const c2 = mergePoe2ReaderResultIntoCache(c1, allRes, 'all_pages');
    assert.equal(c2.profile?.name, '键鼠模式');
    assert.equal(c2.inventory?.items.length, 1, 'inventory must be preserved across AllPages');
    assert.deepEqual(
      c2.skippedPages.map((s) => s.name),
      ['引路石'],
      'OCR garbage skipped names (0通, 是高9％, 30) must be filtered'
    );

    const sortedNames = sortPoe2CachedPages(Object.values(c2.pages)).map((p) => p.name);
    assert.deepEqual(sortedNames, ['1', '2', '4', '引路石-24']);

    // 3. Persist and reload cleanly
    savePoe2StashCache(tmpRoot, c2);
    const reloaded = loadPoe2StashCache(tmpRoot, path.join(tmpRoot, 'nonexistent', 'app', 'PoE2ItemReader.ps1'));
    assert.ok(reloaded);
    assert.equal(Object.keys(reloaded.pages).length, 4);
    assert.equal(reloaded.inventory?.items.length, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
