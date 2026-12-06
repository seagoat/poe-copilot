import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './file-lock.js';
import type { CharacterDecisionNote, CharacterDossier, GameId } from './types.js';

interface PersistedDossiersFile {
  version: 1;
  updatedAt: string;
  items: Record<string, CharacterDossier>;
}

/**
 * Per-character strategic direction & decision ledger shared across Antigravity
 * and DSH harnesses (`dossiers.json`, protected by lockfile).
 */
export class CharacterDossierStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'dossiers.json');
  }

  private key(game: GameId, characterName: string): string {
    return `${game}:${characterName.trim()}`;
  }

  private readAll(): PersistedDossiersFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { version: 1, updatedAt: '', items: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedDossiersFile;
      if (!parsed || typeof parsed !== 'object' || !parsed.items) {
        return { version: 1, updatedAt: '', items: {} };
      }
      return parsed;
    } catch {
      return { version: 1, updatedAt: '', items: {} };
    }
  }

  private writeAll(data: PersistedDossiersFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    data.updatedAt = new Date().toISOString();
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(game: GameId, characterName: string): CharacterDossier | null {
    if (!characterName?.trim()) return null;
    const all = this.readAll();
    return all.items[this.key(game, characterName)] ?? null;
  }

  setDirection(
    game: GameId,
    characterName: string,
    input: { direction?: string | null; stageNote?: string | null }
  ): CharacterDossier {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const k = this.key(game, characterName);
      const now = new Date().toISOString();
      const prev = all.items[k] ?? {
        game,
        characterName: characterName.trim(),
        direction: null,
        stageNote: null,
        decisions: [],
        updatedAt: now
      };
      const next: CharacterDossier = {
        ...prev,
        direction: input.direction !== undefined ? input.direction?.trim() || null : prev.direction,
        stageNote: input.stageNote !== undefined ? input.stageNote?.trim() || null : prev.stageNote,
        updatedAt: now
      };
      all.items[k] = next;
      this.writeAll(all);
      return next;
    });
  }

  upsertDecision(
    game: GameId,
    characterName: string,
    input: { id?: string; topic: string; summary: string }
  ): { dossier: CharacterDossier; note: CharacterDecisionNote } {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const k = this.key(game, characterName);
      const now = new Date().toISOString();
      const prev = all.items[k] ?? {
        game,
        characterName: characterName.trim(),
        direction: null,
        stageNote: null,
        decisions: [],
        updatedAt: now
      };
      const topic = input.topic.trim();
      const summary = input.summary.trim();
      const existingIdx = prev.decisions.findIndex(
        (d) => (input.id && d.id === input.id) || d.topic.toLowerCase() === topic.toLowerCase()
      );
      let note: CharacterDecisionNote;
      const decisions = [...prev.decisions];
      if (existingIdx >= 0) {
        note = {
          ...decisions[existingIdx],
          topic,
          summary,
          updatedAt: now
        };
        decisions[existingIdx] = note;
      } else {
        note = {
          id: input.id || `dec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          topic,
          summary,
          createdAt: now,
          updatedAt: now
        };
        decisions.push(note);
      }
      const next: CharacterDossier = {
        ...prev,
        decisions: decisions.slice(-20),
        updatedAt: now
      };
      all.items[k] = next;
      this.writeAll(all);
      return { dossier: next, note };
    });
  }

  removeDecision(game: GameId, characterName: string, idOrTopic: string): CharacterDossier | null {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const k = this.key(game, characterName);
      const prev = all.items[k];
      if (!prev) return null;
      const q = idOrTopic.trim().toLowerCase();
      const filtered = prev.decisions.filter(
        (d) => d.id !== idOrTopic && d.topic.toLowerCase() !== q
      );
      if (filtered.length === prev.decisions.length) return prev;
      const next: CharacterDossier = {
        ...prev,
        decisions: filtered,
        updatedAt: new Date().toISOString()
      };
      all.items[k] = next;
      this.writeAll(all);
      return next;
    });
  }
}
