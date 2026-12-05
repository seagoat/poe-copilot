import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FileLock, TodoStore, withFileLock } from '../index.js';

function tempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `poe-copilot-${label}-`));
}

test('FileLock is exclusive and reports contention via its timeout', () => {
  const dir = tempDir('lock');
  const target = path.join(dir, 'x.json');

  const first = new FileLock(target);
  assert.equal(first.acquire(), true);

  const second = new FileLock(target, { timeoutMs: 60, retryMs: 10 });
  const started = Date.now();
  assert.equal(second.acquire(), false, 'second acquire must time out while the first holds it');
  assert.ok(Date.now() - started >= 40, 'must have waited for the timeout');

  first.release();
  const third = new FileLock(target, { timeoutMs: 200 });
  assert.equal(third.acquire(), true, 'the lock frees after release');
  third.release();
});

test('FileLock steals a stale lock from a dead owner but respects a live one', () => {
  const dir = tempDir('stale');
  const target = path.join(dir, 'x.json');
  const lockPath = `${target}.lock`;
  const old = new Date(Date.now() - 60_000);

  fs.writeFileSync(lockPath, '999999:1:dead', 'utf8');
  fs.utimesSync(lockPath, old, old);
  const steal = new FileLock(target, { timeoutMs: 100 });
  assert.equal(steal.acquire(), true, 'stale lock with a dead pid is stolen');
  steal.release();

  fs.writeFileSync(lockPath, `${process.pid}:1:live`, 'utf8');
  fs.utimesSync(lockPath, old, old);
  const keep = new FileLock(target, { timeoutMs: 80, retryMs: 10 });
  assert.equal(keep.acquire(), false, 'stale lock with a live pid is respected');
  fs.unlinkSync(lockPath);
});

test('withFileLock runs the body and always releases', () => {
  const dir = tempDir('with');
  const target = path.join(dir, 'y.json');
  assert.equal(
    withFileLock(target, () => 'ok'),
    'ok'
  );
  assert.equal(fs.existsSync(`${target}.lock`), false);

  assert.throws(
    () =>
      withFileLock(target, () => {
        throw new Error('boom');
      }),
    /boom/
  );
  assert.equal(fs.existsSync(`${target}.lock`), false, 'a throwing body still releases');
});

test('a second process appending todos lands every item (no lost update)', async () => {
  const dir = tempDir('xproc');
  const dist = fileURLToPath(new URL('..', import.meta.url));
  const childScript = path.join(dir, 'child.mjs');
  fs.writeFileSync(
    childScript,
    [
      `import { TodoStore } from ${JSON.stringify(
        pathToFileURL(path.join(dist, 'index.js')).href
      )};`,
      `const store = new TodoStore(${JSON.stringify(dir)});`,
      'for (let i = 0; i < 15; i += 1) {',
      "  store.add({ game: 'poe1', goalId: 'g', title: `child-${i}`, boundSnapshotId: 's' });",
      '}',
      ''
    ].join('\n'),
    'utf8'
  );

  const store = new TodoStore(dir);
  const child = spawn(process.execPath, [childScript], { stdio: 'ignore' });
  const childExit = new Promise((resolve, reject) => {
    child.on('exit', (code) => (code === 0 ? resolve(code) : reject(new Error(`child exit ${code}`))));
    child.on('error', reject);
  });

  for (let i = 0; i < 15; i += 1) {
    store.add({ game: 'poe1', goalId: 'g', title: `parent-${i}`, boundSnapshotId: 's' });
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await childExit;

  const items = store.list('poe1', 'g');
  assert.equal(items.length, 30, `expected 30 todos, got ${items.length}`);
  assert.equal(items.filter((t) => t.title.startsWith('child-')).length, 15);
  assert.equal(items.filter((t) => t.title.startsWith('parent-')).length, 15);
});
