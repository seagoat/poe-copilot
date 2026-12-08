import fs from 'node:fs';
import path from 'node:path';
import type {
  GameId,
  PobAgGearEntry,
  PobCharacterSupplement,
  PobSpectreEntry,
  PobVisceraEntry,
  PobVisceraSlot
} from './types.js';

const VALID_VISCERA_SLOTS = new Set<PobVisceraSlot>(['Head', 'Torso', 'Upper Limb', 'Lower Limb']);

function normalizeGrafts(raw: unknown): Array<string | PobVisceraEntry> {
  if (!Array.isArray(raw)) return [];
  const out: Array<string | PobVisceraEntry> = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    } else if (item && typeof item === 'object') {
      const obj = item as {
        slot?: unknown;
        name?: unknown;
        ilvl?: unknown;
        modSummary?: unknown;
        rawText?: unknown;
      };
      const slot = typeof obj.slot === 'string' && VALID_VISCERA_SLOTS.has(obj.slot as PobVisceraSlot)
        ? (obj.slot as PobVisceraSlot)
        : null;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      const modSummary = typeof obj.modSummary === 'string' ? obj.modSummary.trim() : null;
      const rawText = typeof obj.rawText === 'string' ? obj.rawText.trim() : null;
      const ilvl = typeof obj.ilvl === 'number' && Number.isFinite(obj.ilvl) ? obj.ilvl : null;
      if (slot && (name || modSummary || rawText)) {
        out.push({
          slot,
          name: name || '自定义脏器',
          ...(ilvl != null ? { ilvl } : {}),
          ...(modSummary ? { modSummary } : {}),
          ...(rawText ? { rawText } : {})
        });
      }
    }
  }
  return out;
}

interface SupplementStoreFile {
  version: 1;
  supplements: Record<string, PobCharacterSupplement>;
}

export function makeSupplementKey(game: GameId, characterName: string): string {
  return `${game}:${characterName.trim()}`;
}

function normalizeSpectres(raw: unknown): PobSpectreEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PobSpectreEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      const m = trimmed.match(/^(\S+)\s*\((.+)\)$/);
      out.push(m ? { id: m[1], name: m[2] } : { id: trimmed, name: null });
    } else if (item && typeof item === 'object') {
      const obj = item as { id?: unknown; name?: unknown };
      const id = typeof obj.id === 'string' ? obj.id.trim() : '';
      if (!id) continue;
      out.push({ id, name: typeof obj.name === 'string' ? obj.name : null });
    }
  }
  return out;
}

function normalizeAgGear(raw: unknown): PobAgGearEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PobAgGearEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf(':');
      if (idx > 0) {
        out.push({ slot: trimmed.slice(0, idx).trim(), name: trimmed.slice(idx + 1).trim(), itemText: null });
      } else {
        out.push({ slot: 'Body Armour', name: trimmed, itemText: null });
      }
    } else if (item && typeof item === 'object') {
      const obj = item as { slot?: unknown; name?: unknown; itemText?: unknown };
      const slot = typeof obj.slot === 'string' && obj.slot.trim() ? obj.slot.trim() : 'Body Armour';
      const name = typeof obj.name === 'string' ? obj.name.trim() : null;
      const itemText = typeof obj.itemText === 'string' ? obj.itemText.trim() : null;
      if (name || itemText) {
        out.push({ slot, name, itemText });
      }
    }
  }
  return out;
}

export class PobSupplementStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'pob-supplements.json');
  }

  private readFile(): SupplementStoreFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { version: 1, supplements: {} };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<SupplementStoreFile>;
      if (raw && typeof raw.supplements === 'object' && raw.supplements) {
        const normalized: Record<string, PobCharacterSupplement> = {};
        for (const [k, v] of Object.entries(raw.supplements)) {
          if (!v || typeof v !== 'object') continue;
          normalized[k] = {
            ...v,
            entities: {
              ...(v.entities ?? {}),
              spectres: normalizeSpectres(v.entities?.spectres),
              animateGuardian: normalizeAgGear(v.entities?.animateGuardian),
              graftOrMerc: normalizeGrafts(v.entities?.graftOrMerc)
            }
          };
        }
        return { version: 1, supplements: normalized };
      }
    } catch {
      // ignore corrupted file and recover cleanly
    }
    return { version: 1, supplements: {} };
  }

  private writeFile(data: SupplementStoreFile): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(game: GameId, characterName: string): PobCharacterSupplement | null {
    const key = makeSupplementKey(game, characterName);
    const data = this.readFile();
    return data.supplements[key] ?? null;
  }

  listAll(): PobCharacterSupplement[] {
    return Object.values(this.readFile().supplements);
  }

  upsert(input: {
    game: GameId;
    characterName: string;
    customMods?: string[];
    configInputs?: Record<string, boolean | number | string>;
    entities?: {
      spectres?: Array<string | PobSpectreEntry>;
      animateGuardian?: Array<string | PobAgGearEntry>;
      graftOrMerc?: Array<string | PobVisceraEntry>;
      pantheon?: string;
      weaponSetNotes?: string;
      spiritNotes?: string;
    };
  }): PobCharacterSupplement {
    const data = this.readFile();
    const key = makeSupplementKey(input.game, input.characterName);
    const prev = data.supplements[key];
    const now = new Date().toISOString();

    const mergedEntities =
      input.entities !== undefined
        ? {
            ...(prev?.entities ?? {}),
            ...(input.entities.spectres !== undefined
              ? { spectres: normalizeSpectres(input.entities.spectres) }
              : {}),
            ...(input.entities.animateGuardian !== undefined
              ? { animateGuardian: normalizeAgGear(input.entities.animateGuardian) }
              : {}),
            ...(input.entities.graftOrMerc !== undefined
              ? { graftOrMerc: normalizeGrafts(input.entities.graftOrMerc) }
              : {}),
            ...(input.entities.pantheon !== undefined ? { pantheon: input.entities.pantheon } : {}),
            ...(input.entities.weaponSetNotes !== undefined
              ? { weaponSetNotes: input.entities.weaponSetNotes.trim() || undefined }
              : {}),
            ...(input.entities.spiritNotes !== undefined
              ? { spiritNotes: input.entities.spiritNotes.trim() || undefined }
              : {})
          }
        : prev?.entities ?? {};

    const next: PobCharacterSupplement = {
      key,
      game: input.game,
      characterName: input.characterName.trim(),
      customMods: input.customMods !== undefined ? input.customMods : prev?.customMods ?? [],
      configInputs: input.configInputs !== undefined ? input.configInputs : prev?.configInputs ?? {},
      entities: mergedEntities,
      updatedAt: now
    };

    data.supplements[key] = next;
    this.writeFile(data);
    return next;
  }
}
