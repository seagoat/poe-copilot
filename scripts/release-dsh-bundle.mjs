#!/usr/bin/env node
// Build a self-contained DSH bundle directory for distribution.
//
//   node scripts/release-dsh-bundle.mjs
//
// Why this exists: the development package (packages/dsh-bundle) imports
// `@poe-copilot/runtime` as a workspace dependency, which cannot be resolved when
// DSH installs the bundle from a git ref (`package.json` with workspace:*). The
// release copy has no dependencies at all — lib/host.js is already a bundle — so
// `pnpm add git+https://…#<commit>&path:/release/dsh-bundle` just works.
//
// Output: release/dsh-bundle/ (checked in, regenerated on every release).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SRC = path.join(REPO_ROOT, 'packages/dsh-bundle');
const OUT = path.join(REPO_ROOT, 'release/dsh-bundle');

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

// 1. Always build first: lib/host.js, ui/index.html and goals/ must be current.
run('node scripts/build.mjs', SRC);

// 2. Assemble the dependency-free copy.
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const pkg = readJson(path.join(SRC, 'package.json'));
const releasePkg = {
  name: 'poe-copilot-dsh',
  version: pkg.version,
  private: true,
  type: 'module',
  description: pkg.description,
  exports: {
    '.': './lib/host.js',
    './client': './client.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg'
  },
  files: [
    'lib/host.js',
    'client.js',
    'cordis.patch.yml',
    'locale/*.json',
    'docs',
    'icon.svg',
    'ui/index.html',
    'goals'
  ],
  dsh: pkg.dsh
};
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(releasePkg, null, 2) + '\n', 'utf8');

const copy = (rel) => {
  const from = path.join(SRC, rel);
  const to = path.join(OUT, rel);
  if (!fs.existsSync(from)) {
    console.warn(`  missing (skipped): ${rel}`);
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
};
for (const rel of ['lib/host.js', 'client.js', 'locale', 'docs', 'icon.svg', 'ui', 'goals']) copy(rel);

// 3. Patch with the release package name (it is what DSH will mount).
const patch = fs.readFileSync(path.join(SRC, 'cordis.patch.yml'), 'utf8').replaceAll('@local/poe-copilot-dsh', 'poe-copilot-dsh');
fs.writeFileSync(path.join(OUT, 'cordis.patch.yml'), patch, 'utf8');

// Size for the log line (du is not available on every Windows shell).
const walkSize = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? walkSize(p) : fs.statSync(p).size;
  }
  return total;
};
const sizeKb = Math.round(walkSize(OUT) / 1024);
console.log(`\nrelease/dsh-bundle ready: poe-copilot-dsh@${releasePkg.version} (${sizeKb} KB)`);
console.log('next: node scripts/gen-market-index.mjs && git add -A && commit && push');
