import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './file-lock.js';
import type { BuildGoalSpec, DiagnosticReport, GameId, TodoItem } from './types.js';

interface PersistedTodosFile {
  version: 1;
  updatedAt: string;
  items: TodoItem[];
}

export class TodoStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'todos.json');
  }

  private readAll(): TodoItem[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedTodosFile;
      return Array.isArray(parsed.items) ? parsed.items : [];
    } catch {
      return [];
    }
  }

  private writeAll(items: TodoItem[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload: PersistedTodosFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      items
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  /**
   * Serializes one read-modify-write against another harness's process.
   * `todos.json` is whole-file, so an unlocked writer would drop the other
   * side's concurrent edit.
   */
  private mutate<T>(fn: () => T): T {
    return withFileLock(this.filePath, fn);
  }

  ensureSeeded(goal: BuildGoalSpec, snapshotId: string, source = 'goal-seed'): TodoItem[] {
    return this.mutate(() => {
      const all = this.readAll();
      const existingForGoal = all.filter((t) => t.game === goal.game && t.goalId === goal.id);
      if (existingForGoal.length > 0) {
        return existingForGoal;
      }
      const now = new Date().toISOString();
      const seeded: TodoItem[] = goal.initialTodos.map((item) => ({
        id: item.id,
        game: goal.game,
        goalId: goal.id,
        title: item.title,
        detail: item.detail,
        status: 'open',
        priority: item.priority,
        category: item.category,
        gapCode: item.gapCode,
        boundSnapshotId: snapshotId,
        verifiedSnapshotId: null,
        autoStatus: item.gapCode ? 'gap_still_open' : 'manual',
        source,
        createdAt: now,
        updatedAt: now
      }));
      if (seeded.length > 0) {
        this.writeAll([...all, ...seeded]);
      }
      return seeded;
    });
  }

  list(game: GameId, goalId?: string): TodoItem[] {
    const all = this.readAll();
    return all.filter((t) => t.game === game && (!goalId || t.goalId === goalId));
  }

  toggle(id: string, status?: 'open' | 'done', snapshotId?: string): TodoItem | null {
    return this.mutate(() => {
      const all = this.readAll();
      const idx = all.findIndex((t) => t.id === id);
      if (idx === -1) return null;
      const current = all[idx];
      const nextStatus = status ?? (current.status === 'done' ? 'open' : 'done');
      const updated: TodoItem = {
        ...current,
        status: nextStatus,
        verifiedSnapshotId:
          nextStatus === 'done' && snapshotId ? snapshotId : current.verifiedSnapshotId,
        updatedAt: new Date().toISOString()
      };
      all[idx] = updated;
      this.writeAll(all);
      return updated;
    });
  }

  add(input: {
    game: GameId;
    goalId: string;
    title: string;
    detail?: string;
    priority?: 'P0' | 'P1' | 'P2';
    category?: string;
    gapCode?: string;
    boundSnapshotId: string;
    source?: string;
  }): TodoItem {
    return this.mutate(() => {
      const all = this.readAll();
      const now = new Date().toISOString();
      const item: TodoItem = {
        id: `todo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        game: input.game,
        goalId: input.goalId,
        title: input.title.trim(),
        detail: (input.detail ?? '').trim(),
        status: 'open',
        priority: input.priority ?? 'P1',
        category: input.category ?? 'custom',
        gapCode: input.gapCode,
        boundSnapshotId: input.boundSnapshotId,
        verifiedSnapshotId: null,
        autoStatus: input.gapCode ? 'gap_still_open' : 'manual',
        source: input.source ?? 'poe-copilot',
        createdAt: now,
        updatedAt: now
      };
      all.push(item);
      this.writeAll(all);
      return item;
    });
  }

  remove(id: string): boolean {
    return this.mutate(() => {
      const all = this.readAll();
      const next = all.filter((t) => t.id !== id);
      if (next.length === all.length) return false;
      this.writeAll(next);
      return true;
    });
  }

  /**
   * Edit an existing todo in place (title / detail / priority / category).
   * Detail is where the actionable advice lives — steps, cost, expected gain,
   * how to verify — so it can be enriched after a chat without losing history.
   */
  update(
    id: string,
    patch: {
      title?: string;
      detail?: string;
      priority?: 'P0' | 'P1' | 'P2';
      category?: string;
      /** Rebind a stale manual todo to the snapshot it was just re-verified against. */
      boundSnapshotId?: string;
    }
  ): TodoItem | null {
    return this.mutate(() => {
      const all = this.readAll();
      const index = all.findIndex((t) => t.id === id);
      if (index < 0) return null;
      const current = all[index];
      const next: TodoItem = {
        ...current,
        ...(patch.title != null ? { title: patch.title } : {}),
        ...(patch.detail != null ? { detail: patch.detail } : {}),
        ...(patch.priority != null ? { priority: patch.priority } : {}),
        ...(patch.category != null ? { category: patch.category } : {}),
        ...(patch.boundSnapshotId != null ? { boundSnapshotId: patch.boundSnapshotId } : {}),
        updatedAt: new Date().toISOString()
      };
      const items = [...all];
      items[index] = next;
      this.writeAll(items);
      return next;
    });
  }

  /**
   * Re-verifies all TODO items for a goal against a fresh DiagnosticReport.
   * Items linked to a gapCode whose gap is now green or absent are marked `gap_resolved`.
   */
  /**
   * Turn the current diagnostic gaps into TODOs so advice never gets lost in chat.
   *
   * One todo per red/yellow gap code (existing codes are left alone), then the
   * usual re-verify pass auto-closes the ones whose gap has disappeared. Returns
   * the goal's todo list after syncing.
   */
  syncFromReport(report: DiagnosticReport, autoCloseResolved = true): TodoItem[] {
    this.mutate(() => {
      const all = this.readAll();
      const tracked = new Set(
        all
          .filter((t) => t.game === report.game && t.goalId === report.goalId && t.gapCode)
          .map((t) => t.gapCode)
      );
      const now = new Date().toISOString();
      const additions: TodoItem[] = [];
      for (const gap of report.gaps) {
        if (gap.severity === 'green') continue;
        if (tracked.has(gap.code)) continue;
        tracked.add(gap.code);
        additions.push({
          id: `gap-${gap.code.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`,
          game: report.game,
          goalId: report.goalId,
          title: gap.title,
          detail: [
            gap.summary,
            gap.evidence.length > 0 ? `依据：${gap.evidence.slice(0, 4).join('；')}` : null,
            `操作：${gap.suggestedAction}`,
            `来源：诊断 ${report.snapshotId} · ${gap.code}`
          ]
            .filter(Boolean)
            .join('\n'),
          status: 'open',
          priority: gap.severity === 'red' ? 'P0' : 'P1',
          category: gap.category,
          gapCode: gap.code,
          boundSnapshotId: report.snapshotId,
          autoStatus: 'gap_still_open',
          source: 'diagnose-sync',
          createdAt: now,
          updatedAt: now
        });
      }
      if (additions.length > 0) {
        this.writeAll([...all, ...additions]);
      }
    });
    return this.reverifyAgainstReport(report, autoCloseResolved);
  }

  reverifyAgainstReport(report: DiagnosticReport, autoCloseResolved = false): TodoItem[] {
    return this.mutate(() => {
      const all = this.readAll();
      const openGapCodes = new Set(
        report.gaps.filter((g) => g.severity !== 'green').map((g) => g.code)
      );
      const now = new Date().toISOString();
      let changed = false;

      const next = all.map((item) => {
        if (item.game !== report.game || item.goalId !== report.goalId) return item;
        if (!item.gapCode) return item;
        const stillOpen = openGapCodes.has(item.gapCode);
        const nextAuto: TodoItem['autoStatus'] = stillOpen ? 'gap_still_open' : 'gap_resolved';
        const nextStatus = !stillOpen && autoCloseResolved ? 'done' : item.status;
        if (
          item.autoStatus !== nextAuto ||
          item.status !== nextStatus ||
          item.verifiedSnapshotId !== report.snapshotId
        ) {
          changed = true;
          return {
            ...item,
            autoStatus: nextAuto,
            status: nextStatus,
            verifiedSnapshotId: !stillOpen ? report.snapshotId : item.verifiedSnapshotId,
            updatedAt: now
          };
        }
        return item;
      });

      if (changed) {
        this.writeAll(next);
      }
      return next.filter((t) => t.game === report.game && t.goalId === report.goalId);
    });
  }
}
