import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialMarketQueue } from '../rate-limit.js';

test('SerialMarketQueue enforces strict single-flight order and minimum interval', async () => {
  const queue = new SerialMarketQueue(60);
  const events: string[] = [];
  const startTimes: number[] = [];

  let active = 0;
  let maxConcurrent = 0;

  const makeTask = (label: string) => async () => {
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    startTimes.push(Date.now());
    events.push(`start:${label}`);
    await new Promise((r) => setTimeout(r, 15));
    events.push(`end:${label}`);
    active -= 1;
    return label;
  };

  const results = await Promise.all([
    queue.run(makeTask('trade-1')),
    queue.run(makeTask('appraisal-2')),
    queue.run(makeTask('trade-3'))
  ]);

  assert.deepEqual(results, ['trade-1', 'appraisal-2', 'trade-3']);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(events, [
    'start:trade-1',
    'end:trade-1',
    'start:appraisal-2',
    'end:appraisal-2',
    'start:trade-3',
    'end:trade-3'
  ]);
  assert.ok(startTimes[1] - startTimes[0] >= 50, 'second call should wait min interval');
  assert.ok(startTimes[2] - startTimes[1] >= 50, 'third call should wait min interval');
});

test('SerialMarketQueue honors explicit 429 cooldown window', async () => {
  const queue = new SerialMarketQueue(20);
  queue.recordCooldown(90, '429 rate limited');
  const snap = queue.getSnapshot();
  assert.ok(snap.cooldownRemainingMs > 0);
  assert.equal(snap.lastError, '429 rate limited');

  const t0 = Date.now();
  await queue.run(async () => 'ok');
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 70, `expected cooldown wait >= 70ms, got ${elapsed}ms`);
});
