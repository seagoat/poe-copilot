import React, { useEffect, useState } from 'react';
import type { GameId } from '@poe-copilot/core';

export interface PobGameEnvStatus {
  game: GameId;
  label: string;
  repo: string;
  status: 'ready' | 'missing' | 'invalid';
  root: string | null;
  source: 'env' | 'config' | 'default' | 'legacy' | 'none';
  installedVersion: string | null;
  installedAt: string | null;
  latestTag: string | null;
  lastCheckedAt: string | null;
  hasUpdate: boolean;
  treeDataDir: string | null;
  detail: string;
}

export interface PobEnvStatusPayload {
  home: string;
  configFile: string;
  platform: string;
  windowsNativeSupported: boolean;
  poe1: PobGameEnvStatus;
  poe2: PobGameEnvStatus;
  translate: {
    dir: string | null;
    presentCount: number;
    expectedCount: number;
    ready: boolean;
    updatedAt: string | null;
  };
  checkedRemote: boolean;
  remoteError: string | null;
}

interface PobInstallJobState {
  jobId: string;
  game: GameId | 'all';
  mode: 'install' | 'update' | 'force';
  status: 'running' | 'done' | 'error';
  stage: string;
  percent: number | null;
  logs: string[];
  alreadyLatest?: boolean;
  updatedGames: GameId[];
  envStatus?: PobEnvStatusPayload | null;
  error?: string | null;
}

interface PobEnginePanelProps {
  activeGame: GameId;
  envStatus: PobEnvStatusPayload | null;
  onStatusChange: (next: PobEnvStatusPayload) => void;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
  onEngineReadyRefresh: () => void;
  onClose: () => void;
}

const SOURCE_LABEL: Record<PobGameEnvStatus['source'], string> = {
  env: '环境变量',
  config: 'config.json',
  default: '默认安装目录',
  legacy: '历史目录',
  none: '未配置'
};

export function PobEnginePanel({
  activeGame,
  envStatus,
  onStatusChange,
  onCallServer,
  onToast,
  onError,
  onEngineReadyRefresh,
  onClose
}: PobEnginePanelProps) {
  const [checking, setChecking] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [savingGame, setSavingGame] = useState<GameId | null>(null);
  const [poe1Draft, setPoe1Draft] = useState('');
  const [poe2Draft, setPoe2Draft] = useState('');
  const [job, setJob] = useState<PobInstallJobState | null>(null);

  useEffect(() => {
    if (envStatus?.poe1.root && !poe1Draft) setPoe1Draft(envStatus.poe1.root);
    if (envStatus?.poe2.root && !poe2Draft) setPoe2Draft(envStatus.poe2.root);
  }, [envStatus?.poe1.root, envStatus?.poe2.root]);

  const handleCheckStatus = async (checkRemote: boolean) => {
    setChecking(true);
    try {
      const res = await onCallServer<PobEnvStatusPayload>('app_pob_env_status', { checkRemote });
      onStatusChange(res);
      if (res.poe1.root) setPoe1Draft(res.poe1.root);
      if (res.poe2.root) setPoe2Draft(res.poe2.root);
      if (checkRemote) {
        if (res.remoteError) {
          onToast(`已刷新本地状态，远端检查部分失败：${res.remoteError}`);
        } else {
          const ups = [res.poe1.hasUpdate ? 'PoB1' : null, res.poe2.hasUpdate ? 'PoB2' : null].filter(Boolean);
          onToast(ups.length > 0 ? `发现新版本：${ups.join(' / ')}` : 'PoB1 与 PoB2 均已对比远端最新版本');
        }
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const handleSavePath = async (game: GameId) => {
    const dir = (game === 'poe1' ? poe1Draft : poe2Draft).trim();
    if (!dir) {
      onError(`请先填写本地 ${game === 'poe1' ? 'PoB1' : 'PoB2'} 目录路径`);
      return;
    }
    setSavingGame(game);
    try {
      const res = await onCallServer<{ ok: boolean; root: string; envStatus: PobEnvStatusPayload }>(
        'app_pob_set_path',
        { game, dir }
      );
      if (res.envStatus) onStatusChange(res.envStatus);
      onToast(`${game === 'poe1' ? 'PoB1' : 'PoB2'} 路径已生效并热重启计算引擎`);
      onEngineReadyRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGame(null);
    }
  };

  const handleStartInstall = async (game: GameId | 'all', mode: 'install' | 'update' | 'force') => {
    try {
      const started = await onCallServer<PobInstallJobState>('app_pob_start_install', {
        game,
        mode,
        withTranslate: true
      });
      setJob(started);
      const deadline = Date.now() + 900_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const polled = await onCallServer<PobInstallJobState>('app_pob_poll_install', {
          jobId: started.jobId
        });
        setJob(polled);
        if (polled.status === 'done') {
          if (polled.envStatus) {
            onStatusChange(polled.envStatus);
            if (polled.envStatus.poe1.root) setPoe1Draft(polled.envStatus.poe1.root);
            if (polled.envStatus.poe2.root) setPoe2Draft(polled.envStatus.poe2.root);
          }
          if (polled.alreadyLatest) {
            onToast('当前已是最新版本，无需更新');
          } else {
            onToast(`PoB 引擎已就绪并热重启（${polled.updatedGames.map((g) => g.toUpperCase()).join(' / ') || '已同步'}）`);
            onEngineReadyRefresh();
          }
          return;
        }
        if (polled.status === 'error') {
          onError(polled.error || 'PoB 下载或更新失败');
          return;
        }
      }
      onError('PoB 下载/更新超时（>15分钟），请稍后检查状态');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRestartWorker = async () => {
    setRestarting(true);
    try {
      const res = await onCallServer<{ ok: boolean; envStatus: PobEnvStatusPayload }>('app_pob_restart_worker', {});
      if (res.envStatus) onStatusChange(res.envStatus);
      onToast('已热重启 pob-calc-mcp 计算引擎');
      onEngineReadyRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestarting(false);
    }
  };

  const busy = Boolean(checking || restarting || savingGame || job?.status === 'running');

  const renderGameCard = (info: PobGameEnvStatus | undefined, game: GameId) => {
    const draft = game === 'poe1' ? poe1Draft : poe2Draft;
    const setDraft = game === 'poe1' ? setPoe1Draft : setPoe2Draft;
    const isCurrent = activeGame === game;
    const badgeClass =
      info?.status === 'ready'
        ? info.hasUpdate
          ? 'badge'
          : 'badge badge-green'
        : 'badge badge-red';
    const badgeStyle =
      info?.status === 'ready' && info.hasUpdate
        ? { background: 'rgba(217, 119, 6, 0.18)', color: '#d97706', border: '1px solid #d97706' }
        : undefined;
    const badgeText = !info
      ? '检测中...'
      : info.status === 'ready'
        ? info.hasUpdate
          ? `有新版本 ${info.latestTag}`
          : '已就绪 ✓'
        : info.status === 'invalid'
          ? '路径无效'
          : '未安装';

    return (
      <div
        key={game}
        className="appraisal-box"
        style={{
          borderColor: isCurrent ? 'var(--accent, #3b82f6)' : undefined
        }}
      >
        <div className="card-header" style={{ marginBottom: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong>{game === 'poe1' ? 'PoB1（流放之路 1）' : 'PoB2（流放之路 2）'}</strong>
            {isCurrent && (
              <span className="badge badge-info" style={{ fontSize: 10 }}>
                当前面板
              </span>
            )}
            <span className={badgeClass} style={{ fontSize: 10, ...badgeStyle }}>
              {badgeText}
            </span>
          </div>
          <div className="actions-row" style={{ gap: 4 }}>
            {info?.status !== 'ready' ? (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy || !envStatus?.windowsNativeSupported}
                onClick={() => void handleStartInstall(game, 'install')}
                title="从 GitHub 自动下载最新源码包到 ~/.poe-copilot/pob 并自动配置"
              >
                一键下载安装
              </button>
            ) : info.hasUpdate ? (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={busy || !envStatus?.windowsNativeSupported}
                onClick={() => void handleStartInstall(game, 'update')}
                title={`更新至 ${info.latestTag}`}
              >
                更新至 {info.latestTag}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-xs"
                disabled={busy || !envStatus?.windowsNativeSupported}
                onClick={() => void handleStartInstall(game, 'update')}
                title="检查并拉取最新 release（若已是最新则跳过）"
              >
                检查并更新
              </button>
            )}
            {info?.status === 'ready' && (
              <button
                type="button"
                className="btn btn-xs"
                disabled={busy || !envStatus?.windowsNativeSupported}
                onClick={() => void handleStartInstall(game, 'force')}
                title="强制重新下载最新版并覆盖（PoB1 会同步强制刷新 70 张简中翻译 CSV）"
              >
                强制重装
              </button>
            )}
          </div>
        </div>

        <div className="muted" style={{ fontSize: 11, lineHeight: 1.5 }}>
          <div>
            版本：<strong>{info?.installedVersion ?? '未知'}</strong>
            {info?.latestTag && (
              <span style={{ marginLeft: 8 }}>
                远端最新：<strong>{info.latestTag}</strong>
              </span>
            )}
            {info?.source && info.source !== 'none' && (
              <span style={{ marginLeft: 8 }}>来源：{SOURCE_LABEL[info.source]}</span>
            )}
          </div>
          {info?.detail && <div>{info.detail}</div>}
          {game === 'poe1' && envStatus && (
            <div>
              简中翻译表（PoeCharm zh-rCN）：
              <strong style={{ color: envStatus.translate.ready ? '#16a34a' : '#d97706' }}>
                {envStatus.translate.ready
                  ? `已就绪 (${envStatus.translate.presentCount}/${envStatus.translate.expectedCount} CSV)`
                  : `缺失 (${envStatus.translate.presentCount}/${envStatus.translate.expectedCount})`}
              </strong>
            </div>
          )}
        </div>

        <div className="actions-row" style={{ marginTop: 6, gap: 6 }}>
          <input
            className="input"
            style={{ flex: 1, fontSize: 11 }}
            placeholder={
              game === 'poe1'
                ? '手动指定本地 PoB1 目录（含 src/HeadlessWrapper.lua 与 runtime/lua51.dll）'
                : '手动指定本地 PoB2 目录（含 src/HeadlessWrapper.lua 与 runtime/lua51.dll）'
            }
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-xs"
            disabled={busy || !draft.trim()}
            onClick={() => void handleSavePath(game)}
          >
            {savingGame === game ? '校验中...' : '校验并应用'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="card" style={{ marginBottom: 10, borderColor: 'var(--accent, #3b82f6)' }}>
      <div className="card-header" style={{ marginBottom: 6 }}>
        <div>
          <div className="section-title" style={{ marginBottom: 2 }}>
            ⚙ {activeGame === 'poe2' ? 'PoB2' : 'PoB1'} 实算引擎管理（pob-calc-mcp）
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            共享配置：{envStatus?.configFile ?? '~/.poe-copilot/config.json'} · 修改路径或更新后自动热重启引擎
          </div>
        </div>
        <div className="actions-row" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            disabled={busy}
            onClick={() => void handleCheckStatus(true)}
            title="连接 GitHub /releases/latest 对比 PoB1 与 PoB2 最新版本（0 API 配额消耗）"
          >
            {checking ? '检查中...' : '检查更新'}
          </button>
          <button
            type="button"
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void handleRestartWorker()}
            title="热重启 pob-calc-mcp 子进程以重新加载配置与本地 PoB 源码"
          >
            {restarting ? '重启中...' : '热重启引擎'}
          </button>
          <button type="button" className="btn btn-xs" onClick={onClose}>
            收起
          </button>
        </div>
      </div>

      {envStatus && !envStatus.windowsNativeSupported && (
        <div className="banner" style={{ marginBottom: 8, fontSize: 11 }}>
          当前系统为 {envStatus.platform}：PoB 官方仅提供 Windows LuaJIT 构建，无法一键下载；请通过「手动指定本地路径」注册 Wine/现成目录。
        </div>
      )}

      {(() => {
        const primaryGame: GameId = activeGame;
        const secondaryGame: GameId = activeGame === 'poe2' ? 'poe1' : 'poe2';
        const primaryInfo = primaryGame === 'poe1' ? envStatus?.poe1 : envStatus?.poe2;
        const secondaryInfo = secondaryGame === 'poe1' ? envStatus?.poe1 : envStatus?.poe2;
        const secLabel = secondaryGame === 'poe1' ? 'PoB1（流放之路 1）' : 'PoB2（流放之路 2）';
        const secMeta = !secondaryInfo
          ? '检测中'
          : secondaryInfo.status === 'ready'
            ? secondaryInfo.hasUpdate
              ? `${secondaryInfo.installedVersion ?? ''} · 有新版本 ${secondaryInfo.latestTag}`
              : `${secondaryInfo.installedVersion ?? ''} · 已就绪`
            : '未安装';
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {renderGameCard(primaryInfo, primaryGame)}
            <details>
              <summary className="muted" style={{ fontSize: 11.5, cursor: 'pointer', userSelect: 'none' }}>
                其他游戏引擎：{secLabel}（{secMeta}）
              </summary>
              <div style={{ marginTop: 6 }}>{renderGameCard(secondaryInfo, secondaryGame)}</div>
            </details>
          </div>
        );
      })()}

      {job && (
        <div className="appraisal-box" style={{ marginTop: 8 }}>
          <div className="card-header" style={{ marginBottom: 4 }}>
            <strong>
              {job.status === 'running'
                ? '⏳ 正在执行 PoB 安装 / 更新...'
                : job.status === 'done'
                  ? '✅ PoB 引擎任务完成'
                  : '❌ PoB 引擎任务失败'}
            </strong>
            {job.percent != null && <span className="muted" style={{ fontSize: 11 }}>{job.percent}%</span>}
          </div>
          <div style={{ fontSize: 11, marginBottom: 4 }}>{job.stage}</div>
          {job.percent != null && (
            <div style={{ height: 6, background: 'rgba(128,128,128,0.2)', borderRadius: 3, overflow: 'hidden', marginBottom: 6 }}>
              <div
                style={{
                  width: `${Math.max(2, Math.min(100, job.percent))}%`,
                  height: '100%',
                  background: job.status === 'error' ? '#ef4444' : 'var(--accent, #3b82f6)',
                  transition: 'width 0.3s ease'
                }}
              />
            </div>
          )}
          {job.logs.length > 0 && (
            <div className="muted" style={{ fontSize: 10.5, maxHeight: 90, overflowY: 'auto', fontFamily: 'monospace' }}>
              {job.logs.slice(-6).map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
