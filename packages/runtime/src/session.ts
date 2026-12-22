// Local POESESSID session state, shared by every host (DSH / standalone / Antigravity).
//
// The cookie itself is never returned: only presence, mtime and the last 401 marker
// are exposed. The write helper exists so a host page can persist a pasted cookie
// without it ever passing through a conversation or a tool argument.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SessionStatus {
  ok: boolean;
  present: boolean;
  savedAt: string | null;
  bytes: number;
  pipelineRoot: string | null;
  sessionFile: string | null;
  loginUrl: string;
  expired: boolean;
  /** Character the pipeline targets: newest snapshot identity, else config.json. */
  targetCharacter: string | null;
  /** Account the API accepted for this cookie: newest snapshot, else config.json. */
  accountName: string | null;
  league: string | null;
  lastFailure: { snapshotId?: string; at?: string | null; error?: string | null } | null;
  hint: string;
}

function copilotHome(): string {
  return process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
}

function readHomeConfig(): Record<string, unknown> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(copilotHome(), 'config.json'), 'utf8'));
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function resolvePipelineRoot(cfg: { pipelineRoot?: string; repoRoot?: string }): string | null {
  const candidates: Array<string | null | undefined> = [
    cfg.pipelineRoot,
    process.env.POE_PIPELINE_ROOT
  ];
  const homeCfg = readHomeConfig();
  if (typeof homeCfg.pipelineRoot === 'string' && homeCfg.pipelineRoot.trim()) {
    candidates.push(homeCfg.pipelineRoot.trim());
  }
  // If characterMcp is recorded inside the _bdanalysis tree, derive sibling poe1_cn
  if (typeof homeCfg.characterMcp === 'string' && homeCfg.characterMcp.trim()) {
    candidates.push(path.resolve(path.dirname(homeCfg.characterMcp.trim()), '..', '..', 'poe1_cn'));
  }
  candidates.push(path.join(copilotHome(), 'repos', 'poe1cn-pipeline'));
  if (cfg.repoRoot) {
    candidates.push(path.resolve(cfg.repoRoot, '..', 'PathOfBuildingCommunity', '_bdanalysis', 'poe1_cn'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return path.resolve(c);
  }
  // If explicitly configured via cfg or env even before directory exists, still honor it
  if (cfg.pipelineRoot) return path.resolve(cfg.pipelineRoot);
  if (process.env.POE_PIPELINE_ROOT) return path.resolve(process.env.POE_PIPELINE_ROOT);
  return null;
}

/** Fallback shared session file when no PoE1 pipeline directory exists (e.g. pure PoE2 user). */
function fallbackHomeSessionFile(): string {
  return path.join(copilotHome(), 'session.txt');
}

function readPipelineConfig(pipelineRoot: string): {
  sessionFile?: unknown;
  characterName?: unknown;
  accountName?: unknown;
  league?: unknown;
} {
  try {
    return JSON.parse(fs.readFileSync(path.join(pipelineRoot, 'config.json'), 'utf8')) as {
      sessionFile?: unknown;
      characterName?: unknown;
      accountName?: unknown;
      league?: unknown;
    };
  } catch {
    return {};
  }
}

function resolveSessionFile(pipelineRoot: string): string {
  const raw = readPipelineConfig(pipelineRoot);
  if (typeof raw.sessionFile === 'string' && raw.sessionFile) {
    return path.join(pipelineRoot, raw.sessionFile);
  }
  return path.join(pipelineRoot, 'session.txt');
}

function normaliseName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The identity recorded by the newest snapshot: `normalized/summary.json`, with
 * `raw/manifest.json` as the fallback. This is what the CN API actually accepted for
 * the cookie in session.txt — the only authoritative source on disk, since the cookie
 * itself carries no account, and config.json may still hold an installer placeholder.
 */
function latestSnapshotIdentity(pipelineRoot: string): { accountName: string | null; characterName: string | null } {
  const empty = { accountName: null, characterName: null };
  const dataDir = path.join(pipelineRoot, 'data');
  const candidates: string[] = [];
  try {
    const latest = fs.readFileSync(path.join(dataDir, 'latest.txt'), 'utf8').trim();
    if (latest) candidates.push(latest);
  } catch {
    // no latest.txt yet
  }
  try {
    const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8')) as {
      snapshots?: Array<Record<string, unknown>>;
    };
    for (const entry of (index.snapshots ?? []).slice().reverse()) {
      const id = typeof entry.snapshotId === 'string' ? entry.snapshotId : '';
      if (id && !candidates.includes(id)) candidates.push(id);
    }
  } catch {
    // no index yet
  }
  for (const id of candidates) {
    for (const rel of [path.join('normalized', 'summary.json'), path.join('raw', 'manifest.json')]) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'snapshots', id, rel), 'utf8')) as Record<string, unknown>;
        const character = (raw.character ?? {}) as Record<string, unknown>;
        const identity = {
          accountName: normaliseName(raw.accountName),
          characterName: normaliseName(character.name) ?? normaliseName(raw.characterName)
        };
        if (identity.accountName || identity.characterName) return identity;
      } catch {
        // try the next candidate
      }
    }
  }
  return empty;
}

export function readSessionStatus(cfg: { pipelineRoot?: string; repoRoot?: string }): SessionStatus {
  const pipelineRoot = resolvePipelineRoot(cfg);
  const loginUrl = 'https://poe.game.qq.com/';
  const pipelineConfig = pipelineRoot ? readPipelineConfig(pipelineRoot) : {};
  const identity = pipelineRoot ? latestSnapshotIdentity(pipelineRoot) : { accountName: null, characterName: null };
  const targetCharacter = identity.characterName ?? normaliseName(pipelineConfig.characterName);
  // The account name is answered by the API, not typed by a human: every snapshot
  // records the accountName the server accepted. Prefer that over config.json, which
  // may still hold the installer's "YourAccount#0000" placeholder (or a typo that
  // already cost a 403) and would otherwise be shown in the panel as if it were true.
  const accountName = identity.accountName ?? normaliseName(pipelineConfig.accountName);
  const league = typeof pipelineConfig.league === 'string' && pipelineConfig.league.trim() ? pipelineConfig.league.trim() : null;
  const file = pipelineRoot ? resolveSessionFile(pipelineRoot) : fallbackHomeSessionFile();
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    text = '';
  }
  let savedAt: string | null = null;
  try {
    savedAt = fs.statSync(file).mtime.toISOString();
  } catch {
    savedAt = null;
  }

  // Newest failed snapshot carries the last 401 (if that is why it failed).
  let lastFailure: SessionStatus['lastFailure'] = null;
  if (pipelineRoot) {
    try {
      const dir = path.join(pipelineRoot, 'data', 'failed');
      const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
      const newest = files[files.length - 1];
      if (newest) {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, newest), 'utf8')) as Record<string, unknown>;
        const errors = Array.isArray(raw.errors) ? raw.errors.map(String) : [];
        lastFailure = {
          snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : newest.replace(/\.json$/, ''),
          at: typeof raw.startedAt === 'string' ? raw.startedAt : null,
          error: errors[0] ?? (typeof raw.error === 'string' ? raw.error : null)
        };
      }
    } catch {
      lastFailure = null;
    }
  }

  // Only a 401 recorded AFTER the cookie was last written counts: a stale failure
  // must not keep the badge red once the user refreshed the cookie.
  const failureAt = lastFailure?.at ? Date.parse(String(lastFailure.at)) : 0;
  const savedMs = savedAt ? Date.parse(savedAt) : 0;
  const present = /POESESSID\s*=/.test(text);
  const expired = Boolean(lastFailure && /401/.test(String(lastFailure.error ?? '')) && failureAt > savedMs);

  return {
    ok: true,
    present,
    savedAt,
    bytes: text.length,
    pipelineRoot,
    sessionFile: file,
    loginUrl,
    expired,
    targetCharacter,
    accountName,
    league,
    lastFailure,
    hint: !present
      ? '还没有 session.txt：在浏览器登录后更新登录态'
      : expired
        ? '登录态已过期（最近一次抓取返回 401），请更新 POESESSID'
        : '登录态看起来正常'
  };
}

const COOKIE_PATTERN = /POESESSID\s*=\s*([0-9a-fA-F]{32})/;

/** The pipeline config's account/character/league (the "target" of every fetch). */
export function readPipelineAccount(cfg: {
  pipelineRoot?: string;
  repoRoot?: string;
}): { accountName: string | null; characterName: string | null; league: string | null; configFile: string | null } {
  const pipelineRoot = resolvePipelineRoot(cfg);
  if (!pipelineRoot) return { accountName: null, characterName: null, league: null, configFile: null };
  const raw = readPipelineConfig(pipelineRoot);
  return {
    accountName: typeof raw.accountName === 'string' ? raw.accountName : null,
    characterName: typeof raw.characterName === 'string' ? raw.characterName : null,
    league: typeof raw.league === 'string' ? raw.league : null,
    configFile: path.join(pipelineRoot, 'config.json')
  };
}

/**
 * Point the pipeline at another account (and optionally its character/league).
 *
 * The POESESSID is account-wide and the character-list endpoint accepts any
 * accountName when a valid session exists, so nothing about the cookie tells the
 * pipeline which account to read — this config is the only switch.
 */
export function updatePipelineAccount(
  cfg: { pipelineRoot?: string; repoRoot?: string },
  input: { accountName: string; characterName?: string | null; league?: string | null }
): { ok: boolean; error?: string; accountName?: string; characterName?: string | null; league?: string | null } {
  const pipelineRoot = resolvePipelineRoot(cfg);
  if (!pipelineRoot) return { ok: false, error: '未配置 pipelineRoot' };
  const accountName = String(input.accountName ?? '').trim();
  if (!accountName) return { ok: false, error: 'accountName 不能为空' };
  const configFile = path.join(pipelineRoot, 'config.json');
  try {
    let conf: Record<string, unknown>;
    try {
      conf = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Record<string, unknown>;
    } catch {
      // A fresh clone only ships config.example.json (the real config is local
      // state). Seed from the example so the first account switch works.
      const exampleFile = path.join(pipelineRoot, 'config.example.json');
      conf = JSON.parse(fs.readFileSync(exampleFile, 'utf8')) as Record<string, unknown>;
    }
    conf.accountName = accountName;
    if (input.characterName) conf.characterName = String(input.characterName).trim();
    if (input.league) conf.league = String(input.league).trim();
    fs.writeFileSync(configFile, JSON.stringify(conf, null, 2) + '\n', 'utf8');
    return {
      ok: true,
      accountName,
      characterName: typeof conf.characterName === 'string' ? conf.characterName : null,
      league: typeof conf.league === 'string' ? conf.league : null
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Persist a pasted cookie; accepts a full cookie string or the bare 32-char value. */
export function writeSessionCookie(
  cfg: { pipelineRoot?: string; repoRoot?: string },
  raw: string
): { ok: boolean; savedAt?: string; sessionFile?: string; error?: string } {
  const match = raw.match(COOKIE_PATTERN) ?? raw.match(/^\s*([0-9a-fA-F]{32})\s*$/);
  if (!match) return { ok: false, error: '没找到 32 位 POESESSID（可整段粘贴 cookie）' };
  const pipelineRoot = resolvePipelineRoot(cfg);
  const file = pipelineRoot ? resolveSessionFile(pipelineRoot) : fallbackHomeSessionFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `POESESSID=${match[1].toLowerCase()}\n`, 'utf8');
    return { ok: true, savedAt: fs.statSync(file).mtime.toISOString(), sessionFile: file };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
