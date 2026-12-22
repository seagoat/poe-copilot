import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSessionStatus, writeSessionCookie } from '../session.js';

test('session resolves pipelineRoot from POE_COPILOT_HOME/config.json when installed outside repo', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-session-home-'));
  const fakeHome = path.join(tmpRoot, 'copilot-home');
  const fakePipeline = path.join(tmpRoot, 'poe1_cn');
  const unrelatedRepo = path.join(tmpRoot, 'installed-plugin');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakePipeline, { recursive: true });
  fs.mkdirSync(unrelatedRepo, { recursive: true });
  fs.writeFileSync(
    path.join(fakeHome, 'config.json'),
    JSON.stringify({ pipelineRoot: fakePipeline }),
    'utf8'
  );

  const prevHome = process.env.POE_COPILOT_HOME;
  const prevPipe = process.env.POE_PIPELINE_ROOT;
  try {
    process.env.POE_COPILOT_HOME = fakeHome;
    delete process.env.POE_PIPELINE_ROOT;

    const writeRes = writeSessionCookie(
      { repoRoot: unrelatedRepo },
      'POESESSID=0123456789abcdef0123456789abcdef'
    );
    assert.equal(writeRes.ok, true);
    assert.equal(writeRes.sessionFile, path.join(fakePipeline, 'session.txt'));

    const status = readSessionStatus({ repoRoot: unrelatedRepo });
    assert.equal(status.ok, true);
    assert.equal(status.present, true);
    assert.equal(status.pipelineRoot, fakePipeline);
    assert.equal(status.sessionFile, path.join(fakePipeline, 'session.txt'));
  } finally {
    if (prevHome === undefined) delete process.env.POE_COPILOT_HOME;
    else process.env.POE_COPILOT_HOME = prevHome;
    if (prevPipe === undefined) delete process.env.POE_PIPELINE_ROOT;
    else process.env.POE_PIPELINE_ROOT = prevPipe;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('session falls back cleanly to POE_COPILOT_HOME/session.txt when no pipelineRoot exists (pure PoE2)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-session-poe2-'));
  const fakeHome = path.join(tmpRoot, 'copilot-home');
  const unrelatedRepo = path.join(tmpRoot, 'installed-plugin');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(unrelatedRepo, { recursive: true });

  const prevHome = process.env.POE_COPILOT_HOME;
  const prevPipe = process.env.POE_PIPELINE_ROOT;
  try {
    process.env.POE_COPILOT_HOME = fakeHome;
    delete process.env.POE_PIPELINE_ROOT;

    const before = readSessionStatus({ repoRoot: unrelatedRepo });
    assert.equal(before.ok, true);
    assert.equal(before.present, false);
    assert.equal(before.sessionFile, path.join(fakeHome, 'session.txt'));

    const writeRes = writeSessionCookie(
      { repoRoot: unrelatedRepo },
      'abcdef0123456789abcdef0123456789'
    );
    assert.equal(writeRes.ok, true);
    assert.equal(writeRes.sessionFile, path.join(fakeHome, 'session.txt'));

    const after = readSessionStatus({ repoRoot: unrelatedRepo });
    assert.equal(after.ok, true);
    assert.equal(after.present, true);
    assert.equal(after.sessionFile, path.join(fakeHome, 'session.txt'));
  } finally {
    if (prevHome === undefined) delete process.env.POE_COPILOT_HOME;
    else process.env.POE_COPILOT_HOME = prevHome;
    if (prevPipe === undefined) delete process.env.POE_PIPELINE_ROOT;
    else process.env.POE_PIPELINE_ROOT = prevPipe;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
