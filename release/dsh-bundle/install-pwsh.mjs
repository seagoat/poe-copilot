#!/usr/bin/env node
// Install a portable PowerShell 7 + the `curl.exe` shim the PoE1 CN pipeline
// needs, so Linux/macOS hosts can fetch snapshots without a Windows machine.
//
//   node scripts/install-pwsh.mjs            # install if missing
//   node scripts/install-pwsh.mjs --force    # re-download
//   POE_PWSH_VERSION=7.7.0 node scripts/install-pwsh.mjs
//
// No root, no package manager: the tarball lands in `$POE_COPILOT_HOME/tools/pwsh`
// (default `~/.poe-copilot/tools/pwsh`) and the shim is a symlink at
// `…/tools/bin/curl.exe` → the system `curl`. `lib/Api.ps1` looks the helper up as
// `curl.exe` (a Windows name), which is the only Windows-specific bit left.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawnSync } from 'node:child_process';

const HOME = process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
const TOOLS = path.join(HOME, 'tools');
const PWSH_DIR = path.join(TOOLS, 'pwsh');
const SHIM_DIR = path.join(TOOLS, 'bin');
const PWSH_BIN = path.join(PWSH_DIR, 'pwsh');
const VERSION = process.env.POE_PWSH_VERSION || '7.7.0';
const FORCE = process.argv.includes('--force');

const log = (msg) => console.error(`[poe-copilot pwsh] ${msg}`);

function assetName() {
  if (process.platform === 'linux') return `powershell-${VERSION}-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
  if (process.platform === 'darwin') return `powershell-${VERSION}-osx-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.gz`;
  return null;
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const request = (target) =>
      https
        .get(target, { headers: { 'user-agent': 'poe-copilot-install-pwsh' } }, (res) => {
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

function extract(tar, dest) {
  // Python's tarfile keeps permission bits and handles UTF-8 names; system tar is
  // the fallback (same order the repo bootstrap uses).
  const interpreters = [process.env.POB_PYTHON_EXE, 'python3', 'python'].filter(Boolean);
  for (const python of interpreters) {
    const py = spawnSync(
      python,
      ['-c', 'import sys, tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2])', tar, dest],
      { stdio: 'ignore' }
    );
    if (py.status === 0) return true;
  }
  const tarResult = spawnSync('tar', ['-xzf', tar, '-C', dest], { stdio: 'inherit' });
  return tarResult.status === 0;
}

function ensureCurlShim() {
  fs.mkdirSync(SHIM_DIR, { recursive: true });
  const shim = path.join(SHIM_DIR, 'curl.exe');
  const curl = spawnSync('which', ['curl'], { encoding: 'utf8' }).stdout?.trim();
  if (!curl) {
    log('curl not found on PATH — the pipeline needs it for HTTP; install curl first');
    return null;
  }
  try {
    fs.rmSync(shim, { force: true });
  } catch {
    // ignore
  }
  fs.symlinkSync(curl, shim);
  log(`curl.exe shim -> ${curl}`);
  return SHIM_DIR;
}

async function main() {
  if (process.platform === 'win32') {
    log('Windows already ships PowerShell 5.1; nothing to do');
    return;
  }
  const asset = assetName();
  if (!asset) {
    log(`unsupported platform ${process.platform}/${process.arch}`);
    process.exitCode = 1;
    return;
  }
  const tmp = path.join(TOOLS, '.tmp-pwsh');
  if (FORCE || !fs.existsSync(PWSH_BIN)) {
    const url = `https://github.com/PowerShell/PowerShell/releases/download/v${VERSION}/${asset}`;
    fs.mkdirSync(tmp, { recursive: true });
    const tar = path.join(tmp, asset);
    log(`downloading ${url}`);
    await download(url, tar);
    log(`extracting (~${Math.round(fs.statSync(tar).size / 1024 / 1024)} MB)`);
    fs.rmSync(PWSH_DIR, { recursive: true, force: true });
    fs.mkdirSync(PWSH_DIR, { recursive: true });
    if (!extract(tar, PWSH_DIR)) throw new Error('extract failed (python and tar)');
    fs.chmodSync(PWSH_BIN, 0o755);
    fs.rmSync(tmp, { recursive: true, force: true });
  } else {
    log(`pwsh present: ${PWSH_BIN}`);
  }
  const shimDir = ensureCurlShim();

  const version = spawnSync(PWSH_BIN, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
    encoding: 'utf8'
  });
  log(`pwsh ${version.stdout?.trim() || '?'} at ${PWSH_BIN}`);
  if (shimDir) {
    log('the DSH host prepends that shim dir to PATH and sets POE1CN_PS automatically on restart');
  }
  log('done');
}

main().catch((error) => {
  log(`failed: ${error && error.message ? error.message : String(error)}`);
  process.exitCode = 1;
});
