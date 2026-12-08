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

// Upstream MCP servers are installed as commit-pinned tarball dependencies, so a
// bundle install pulls them automatically (prebuilt, dependency-free releases —
// see each repo's scripts/release.mjs). Tarballs, not git+https: pnpm's
// `blockExoticSubdeps` rejects git dependencies nested under another package.
const GH = 'https://github.com/seagoat';
const MCP_REPOS = [
  'poe-character-mcp',
  'poe-trade-mcp',
  'pob-calc-mcp',
  'poe-ninja-mcp',
  'poe1cn-pipeline'
];
const LOCAL_CANDIDATES = {
  'poe-character-mcp': [
    process.env.POE_CHARACTER_MCP_DIR,
    'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe-character-mcp',
    path.join(process.env.USERPROFILE ?? '', '.poe-copilot/repos/poe-character-mcp')
  ],
  'poe-trade-mcp': [process.env.POE_TRADE_MCP_DIR, 'E:/worksrc/poe-trade-mcp'],
  'pob-calc-mcp': [process.env.POB_CALC_MCP_DIR, 'E:/worksrc/pob-calc-mcp'],
  'poe-ninja-mcp': [process.env.POE_NINJA_MCP_DIR, 'E:/worksrc/poe-ninja-mcp'],
  'poe1cn-pipeline': [process.env.POE1CN_DIR, 'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe1_cn']
};

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

function commitFor(name) {
  for (const candidate of LOCAL_CANDIDATES[name] ?? []) {
    if (!candidate || !fs.existsSync(path.join(candidate, '.git'))) continue;
    try {
      const sha = execSync('git rev-parse HEAD', { cwd: candidate, encoding: 'utf8' }).trim();
      if (/^[0-9a-f]{40}$/.test(sha)) {
        console.log(`  pin ${name} -> ${sha.slice(0, 12)} (${candidate})`);
        return sha;
      }
    } catch {
      // try the next candidate
    }
  }
  console.log(`  pin ${name} -> main (no local checkout found)`);
  return 'main';
}

// The MCP servers are NOT declared as dependencies: pnpm's blockExoticSubdeps
// refuses non-registry dependencies nested under a git/tarball-installed bundle.
// The release ships repos.json (name + pinned commit) and host.js/bootstrap.mjs
// downloads them into ~/.poe-copilot/repos on first use instead.
const pins = {};
for (const name of MCP_REPOS) pins[name] = commitFor(name);
const dependencies = {};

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
    'bootstrap.mjs',
    'install-pwsh.mjs',
    'repos.json',
    'client.js',
    'cordis.patch.yml',
    'locale/*.json',
    'docs',
    'icon.svg',
    'ui/index.html',
    'goals'
  ],
  // Pull the prebuilt MCP servers + pipeline on install; host.js resolves them from
  // node_modules and falls back to ~/.poe-copilot/repos for dev checkouts.
  dependencies,
  dsh: pkg.dsh
};
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(releasePkg, null, 2) + '\n', 'utf8');
// Pinned MCP/pipeline commits for the first-use bootstrap (host.js + bootstrap.mjs).
fs.writeFileSync(path.join(OUT, 'repos.json'), JSON.stringify({ version: 1, repos: pins }, null, 2) + '\n', 'utf8');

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
fs.copyFileSync(path.join(REPO_ROOT, 'scripts/bootstrap-repos.mjs'), path.join(OUT, 'bootstrap.mjs'));
// Non-Windows installs need this next to the bundle: the panel tells them to run it.
fs.copyFileSync(path.join(REPO_ROOT, 'scripts/install-pwsh.mjs'), path.join(OUT, 'install-pwsh.mjs'));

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
