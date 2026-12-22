import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UiStateStore } from '../index.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-uistate-'));
}

test('UiStateStore merges partial patches and reports the writer', () => {
  const dir = tempDir();
  const store = new UiStateStore(dir);

  assert.deepEqual(store.read().ui, {}, 'absent file reads as empty state');

  const first = store.patch({ activeTab: 'trade', priceCurrency: 'divine' }, 'dsh');
  assert.equal(first.source, 'dsh');
  assert.equal(first.ui.activeTab, 'trade');

  const second = store.patch({ activeTab: 'todos' }, 'antigravity');
  assert.equal(second.source, 'antigravity');
  assert.equal(second.ui.activeTab, 'todos', 'patch overwrites one key');
  assert.equal(second.ui.priceCurrency, 'divine', 'other keys survive');

  const reread = new UiStateStore(dir).read();
  assert.equal(reread.ui.activeTab, 'todos');
  assert.ok(reread.updatedAt > first.updatedAt);
});

test('UiStateStore drops non-JSON values instead of failing the whole write', () => {
  const dir = tempDir();
  const store = new UiStateStore(dir);
  const next = store.patch({
    good: 'ok',
    count: 3,
    bad: undefined,
    fn: () => 1,
    nan: Number.NaN,
    nested: { keep: 1, dropMe: undefined, deep: [1, 'two', undefined] }
  });
  assert.equal(next.ui.good, 'ok');
  assert.equal(next.ui.count, 3);
  assert.equal('bad' in next.ui, false);
  assert.equal('fn' in next.ui, false);
  assert.equal('nan' in next.ui, false);
  assert.deepEqual(next.ui.nested, { keep: 1, deep: [1, 'two'] });
});

test('UiStateStore refuses an oversized document', () => {
  const dir = tempDir();
  const store = new UiStateStore(dir);
  const huge = 'x'.repeat(70 * 1024);
  assert.throws(() => store.patch({ blob: huge }), /上限/);
  assert.deepEqual(store.read().ui, {}, 'a refused write leaves the file untouched');
});

test('UiStateStore merges activeSnapshotByGame across games without clobbering', () => {
  const dir = tempDir();
  const store = new UiStateStore(dir);
  store.patch({ activeGame: 'poe2', activeSnapshotByGame: { poe2: '20261221-211512' } }, 'antigravity');
  const next = store.patch({ activeSnapshotByGame: { poe1: '20261210-221846' } }, 'antigravity');
  assert.deepEqual(next.ui.activeSnapshotByGame, {
    poe2: '20261221-211512',
    poe1: '20261210-221846'
  });
  assert.equal(next.ui.activeGame, 'poe2');
});
