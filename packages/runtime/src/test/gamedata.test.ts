import assert from 'node:assert/strict';
import test from 'node:test';
import { OfflineGamedataIndex } from '../gamedata-index.js';

test('OfflineGamedataIndex searches PoE2 and PoE1 mechanics guardrails without hallucination', async () => {
  const index = new OfflineGamedataIndex();

  const poe2Mech = await index.search({ game: 'poe2', query: '工艺台', kind: 'mechanic', limit: 5 });
  assert.equal(poe2Mech.ok, true);
  assert.ok(poe2Mech.hits.length >= 1);
  assert.ok(poe2Mech.hits.some((h) => /无工艺台|No Crafting Bench/i.test(h.name)));

  const poe1Mech = await index.search({ game: 'poe1', query: 'GCP', kind: 'mechanic', limit: 5 });
  assert.equal(poe1Mech.ok, true);
  assert.ok(poe1Mech.hits.length >= 1);
  assert.ok(poe1Mech.hits.some((h) => /仅限辅助|Vendor Recipe/i.test(h.name)));
});
