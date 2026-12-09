#!/usr/bin/env node
// First-use bootstrap for bundle-only installs.
//
// Downloads the commit-pinned MCP servers + PoE1 pipeline (see repos.json next to
// this file) into `$POE_COPILOT_HOME/repos` (~/.poe-copilot/repos), then records
// the paths in the shared home config. No git, no pnpm, no build: the packages
// ship prebuilt releases, and only the pipeline's PowerShell scripts are plain
// files.
//
//   node bootstrap.mjs            # download what is missing
//   node bootstrap.mjs --force    # re-download everything
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const HOME = process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
const REPOS_DIR = path.join(HOME, 'repos');
const CONFIG_FILE = path.join(HOME, 'config.json');
// Next to the script when run from an installed bundle; in the repo checkout the
// pins live in the release directory produced by scripts/release-dsh-bundle.mjs.
const PINS_FILE = [
  path.join(HERE, 'repos.json'),
  path.join(HERE, '..', 'release', 'dsh-bundle', 'repos.json')
].find((candidate) => {
  try {
    return fs.existsSync(candidate);
  } catch {
    return false;
  }
});
const FORCE = process.argv.includes('--force');
const GH = 'https://codeload.github.com/seagoat';

// Entry file that proves a repo is present and complete.
const ENTRY = {
  'poe-character-mcp': 'release/dist/index.mjs',
  'poe-trade-mcp': 'release/dist/index.mjs',
  'pob-calc-mcp': 'release/dist/index.mjs',
  'poe-ninja-mcp': 'release/dist/index.mjs',
  'poe1cn-pipeline': 'PoE1CN.ps1'
};

const log = (msg) => console.error(`[poe-copilot bootstrap] ${msg}`);
const exists = (p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
};

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = (target) =>
      https
        .get(target, { headers: { 'user-agent': 'poe-copilot-bootstrap' } }, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            request(new URL(res.headers.location, target).toString());
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`${target} -> HTTP ${res.statusCode}`));
            return;
          }
          const out = fs.createWriteStream(dest);
          res.pipe(out);
          out.on('finish', () => out.close(() => resolve()));
          out.on('error', reject);
        })
        .on('error', reject);
    request(url);
  });
}

async function ensureRepo(name, sha) {
  const dir = path.join(REPOS_DIR, name);
  const entry = path.join(dir, ENTRY[name]);
  // A pin only means something if the installed copy is compared against it. The sha
  // is recorded in `.pin` when the archive is unpacked; a present directory with a
  // different (or missing) record is stale and gets replaced. Without this, bumping
  // repos.json shipped nothing to installs that already had the files — the pin was
  // decoration that only ever mattered on a first run.
  if (!FORCE && exists(entry)) {
    let recorded = '';
    try {
      recorded = fs.readFileSync(path.join(dir, '.pin'), 'utf8').trim();
    } catch {
      recorded = '';
    }
    if (recorded === sha) {
      log(`${name}: present (${sha.slice(0, 12)})`);
      return;
    }
    log(`${name}: pin ${recorded ? recorded.slice(0, 12) : '(unrecorded)'} -> ${sha.slice(0, 12)}, re-downloading`);
  }
  const tmpDir = path.join(HOME, '.tmp-bootstrap', `${name}-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const tar = path.join(tmpDir, 'source.tar.gz');
  log(`${name}: downloading ${sha.slice(0, 12)} ...`);
  await download(`${GH}/${name}/tar.gz/${sha}`, tar);

  const extractDir = path.join(tmpDir, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });
  // Windows bsdtar mangles UTF-8 filenames under a GBK code page (repos contain
  // Chinese script names). Python's tarfile handles them; bsdtar is the fallback.
  // Linux ships `python3` only, so try the interpreter names instead of assuming
  // `python` exists (a bare ENOENT here used to fall through to tar silently).
  const pythonCandidates = [process.env.POB_PYTHON_EXE, 'python3', 'python'].filter(
    (candidate) => Boolean(candidate)
  );
  let extractedWithPython = false;
  for (const python of pythonCandidates) {
    const py = spawnSync(
      python,
      ['-c', 'import sys, tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2])', tar, extractDir],
      { stdio: 'inherit' }
    );
    if (py.status === 0) {
      extractedWithPython = true;
      break;
    }
  }
  if (!extractedWithPython) {
    const tarResult = spawnSync('tar', ['-xzf', tar, '-C', extractDir], { stdio: 'inherit' });
    if (tarResult.status !== 0) throw new Error(`extract failed for ${name} (python and tar)`);
  }

  // GitHub archive contains one top-level directory, usually "<repo>-<commit>".
  const roots = fs.readdirSync(extractDir).filter((n) => fs.statSync(path.join(extractDir, n)).isDirectory());
  if (roots.length !== 1) throw new Error(`unexpected archive layout for ${name}: ${roots.join(', ')}`);
  const extracted = path.join(extractDir, roots[0]);
  // poe1cn-pipeline is both the code checkout and the data dir (snapshots/,
  // session.txt). Losing that on every pin bump is data loss, so move user state
  // aside and restore it after the swap. The stash lives inside this download's tmp
  // dir — it must not depend on a variable that only some call sites define.
  const PRESERVE = ['data', 'session.txt', 'config.json', 'reports', 'logs'];
  const stash = path.join(tmpDir, 'preserve');
  fs.mkdirSync(stash, { recursive: true });
  const kept = [];
  for (const rel of PRESERVE) {
    const from = path.join(dir, rel);
    if (!fs.existsSync(from)) continue;
    fs.renameSync(from, path.join(stash, rel));
    kept.push(rel);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.renameSync(extracted, dir);
  for (const rel of kept) {
    fs.renameSync(path.join(stash, rel), path.join(dir, rel));
  }
  fs.rmSync(stash, { recursive: true, force: true });
  if (kept.length > 0) log(`${name}: kept local state (${kept.join(', ')})`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (!exists(entry)) throw new Error(`${name}: archive missing ${ENTRY[name]}`);
  fs.writeFileSync(path.join(dir, '.pin'), sha + '\n', 'utf8');
  log(`${name}: ready -> ${dir}`);
}

async function main() {
  const pins = JSON.parse(fs.readFileSync(PINS_FILE, 'utf8'));
  fs.mkdirSync(REPOS_DIR, { recursive: true });
  for (const [name, sha] of Object.entries(pins.repos ?? {})) {
    await ensureRepo(name, String(sha));
  }

  // Record resolved paths in the shared home config without clobbering user values.
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    config = {};
  }
  const pipelineRoot = path.join(REPOS_DIR, 'poe1cn-pipeline');
  const next = {
    version: 1,
    ...config,
    reposDir: REPOS_DIR,
    dataDir: config.dataDir ?? path.join(HOME, 'data'),
    pipelineRoot,
    characterMcp: path.join(REPOS_DIR, 'poe-character-mcp', 'release/dist/index.mjs'),
    tradeMcp: path.join(REPOS_DIR, 'poe-trade-mcp', 'release/dist/index.mjs'),
    appraisalMcp: path.join(REPOS_DIR, 'poe-trade-mcp', 'release/dist/appraisal.mjs'),
    pobCalcMcp: path.join(REPOS_DIR, 'pob-calc-mcp', 'release/dist/index.mjs'),
    ninjaMcp: path.join(REPOS_DIR, 'poe-ninja-mcp', 'release/dist/index.mjs')
  };
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  log(`config written: ${CONFIG_FILE}`);
  log('done');
}

main().catch((error) => {
  log(`failed: ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
});
