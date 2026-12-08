import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupplementCapabilities } from '../supplement-capabilities.js';

test('PoE1 S31 enables spectres, AG, wickermanViscera, and customMods', () => {
  const caps = getSupplementCapabilities('poe1', 'S31赛季');
  assert.deepEqual(caps.activeModules, ['spectres', 'animateGuardian', 'wickermanViscera', 'customMods']);
  assert.equal(caps.modules.wickermanViscera.enabled, true);
  assert.equal(caps.modules.weaponSetSpirit.enabled, false);
  assert.match(caps.cardTitle, /柳条人/);
});

test('PoE1 future league or permanent disables S31 Wickerman while keeping core PoE1 modules', () => {
  const s32 = getSupplementCapabilities('poe1', 'S32赛季');
  assert.deepEqual(s32.activeModules, ['spectres', 'animateGuardian', 'customMods']);
  assert.equal(s32.modules.wickermanViscera.enabled, false);
  assert.match(s32.modules.wickermanViscera.reason ?? '', /S31/);

  const std = getSupplementCapabilities('poe1', '永久');
  assert.equal(std.modules.wickermanViscera.enabled, false);
});

test('PoE2 disables PoE1 modules and enables weaponSetSpirit + customMods', () => {
  const caps = getSupplementCapabilities('poe2', '周年庆巅峰挑战');
  assert.deepEqual(caps.activeModules, ['weaponSetSpirit', 'customMods']);
  assert.equal(caps.modules.spectres.enabled, false);
  assert.equal(caps.modules.animateGuardian.enabled, false);
  assert.equal(caps.modules.wickermanViscera.enabled, false);
  assert.equal(caps.modules.weaponSetSpirit.enabled, true);
  assert.doesNotMatch(caps.cardTitle, /柳条人|幻化守卫|灵体/);
  assert.match(caps.chatPrompt('黄瓜不'), /武器组|精魂/);
});

