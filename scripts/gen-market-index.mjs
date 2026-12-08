#!/usr/bin/env node
// Generate the DSH plugin market index for this repo.
//
//   node scripts/gen-market-index.mjs [--out market/index.json]
//
// DSH has no official marketplace manager, but it reads any index URL you add in
// Settings. Git-sourced versions MUST pin a commit, so this script reads HEAD and
// writes a format-1 index (see @deepseek-ai/dsh-plugin-market-index).
//
// After publishing a new release: bump packages/dsh-bundle/package.json, commit,
// push, then run this script so the pinned commit matches what users install.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OUT = path.resolve(REPO_ROOT, process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : 'market/index.json');

const run = (cmd) => execSync(cmd, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
const commit = run('git rev-parse HEAD');
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`unexpected commit: ${commit}`);
const publishTimestamp = Number(run('git log -1 --format=%ct'));
// The release copy is dependency-free; the dev package imports the workspace runtime
// and therefore cannot be installed from a bare git ref.
const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'release/dsh-bundle/package.json'), 'utf8'));

const index = {
  format: 1,
  title: { en: 'PoE Copilot plugins', zh: 'PoE Copilot 插件' },
  description: {
    en: 'Build copilot for Path of Exile: snapshots, PoB math, trade, diagnostics and TODOs.',
    zh: '流放之路构筑副驾：快照、PoB 实算、市集、诊断与待办。'
  },
  metadata: {
    categories: {
      game: { title: { en: 'Game helpers', zh: '游戏辅助' } }
    },
    labels: {
      'dsh-plugin': { title: { en: 'DSH plugin', zh: 'DSH 插件' } },
      'path-of-exile': { title: { en: 'Path of Exile', zh: '流放之路' } },
      'path-of-building': { title: { en: 'Path of Building', zh: 'PoB 实算' } }
    },
    sortKeys: {
      publishTime: { title: { en: 'Newest', zh: '最新发布' }, order: 'desc' }
    }
  },
  plugins: [
    {
      name: pkg.name,
      title: { en: 'PoE Build Copilot', zh: 'PoE 构筑 Copilot' },
      description: {
        en: 'Right-sidebar copilot: character diagnostics, TODOs, 1:1 stash layout, item appraisal and real PoB ΔDPS/ΔEHP.',
        zh: '右侧栏构筑副驾：角色诊断、待办、1:1 仓库布局、物品估价与 PoB 实算 ΔDPS/ΔEHP。'
      },
      author: 'seagoat',
      homepage: 'https://github.com/seagoat/poe-copilot',
      repository: { url: 'https://github.com/seagoat/poe-copilot', directory: 'release/dsh-bundle' },
      metadata: {
        category: 'game',
        keywords: [
          'dsh',
          'dsh-plugin',
          'dsh-bundle',
          'deepseek-harness',
          'poe',
          'path-of-exile',
          'poe2',
          'build',
          'copilot',
          'pob',
          'path-of-building'
        ],
        labels: ['dsh-plugin', 'path-of-exile', 'path-of-building'],
        sortKeys: { publishTime: publishTimestamp }
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp,
          source: {
            type: 'git',
            url: 'https://github.com/seagoat/poe-copilot',
            commit,
            path: 'release/dsh-bundle'
          },
          engines: { dsh: '>=0.2.0' }
        }
      ]
    }
  ]
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(index, null, 2) + '\n', 'utf8');
console.log(`wrote ${OUT}`);
console.log(`  plugin ${pkg.name}@${pkg.version} -> ${commit.slice(0, 12)}`);
console.log(`  raw URL: https://raw.githubusercontent.com/seagoat/poe-copilot/main/${path.relative(REPO_ROOT, OUT).replaceAll('\\', '/')}`);
