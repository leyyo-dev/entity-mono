import fs from 'node:fs';
import path from 'node:path';

/**
 * The actions of Leyyo itself that no text file declares: changing an `@Immutable` field and a
 * record marker (`docs/design.md`, "Writes").
 */
export const RESERVED_ACTIONS = ['set-immutable', 'set-marker'];

/** A text file read, with the time it was changed. */
interface ReadFile {
  readonly mtimeMs: number;
  readonly actions: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * The actions of the entities of a package: the keys of the `actions` group under each entity's
 * FQN in `src/assets/i18n/*.json` (`"velo.catalog.Bike": { "actions": { "reserve": "…" } }`),
 * without their variations (`reserve#confirm`). Read through node fs and kept until a file changes,
 * so a keystroke costs a `stat` per file.
 */
export interface EntityActions {
  /** The actions by entity FQN, of every language file of the package at `dir`. */
  of(dir: string): ReadonlyMap<string, ReadonlySet<string>>;
}

class EntityActionsImpl implements EntityActions {
  private readonly _files = new Map<string, ReadFile>();

  of(dir: string): ReadonlyMap<string, ReadonlySet<string>> {
    const folder = path.join(dir, 'src', 'assets', 'i18n');
    let names: string[];
    try {
      names = fs.readdirSync(folder).filter((n) => n.endsWith('.json'));
    } catch {
      return new Map();
    }
    const all = new Map<string, Set<string>>();
    for (const name of names) {
      for (const [fqn, actions] of this._read(path.join(folder, name))) {
        const set = all.get(fqn) ?? new Set<string>();
        actions.forEach((a) => set.add(a));
        all.set(fqn, set);
      }
    }
    return all;
  }

  /** The actions of one file, read again only when it changed. */
  private _read(file: string): ReadonlyMap<string, ReadonlySet<string>> {
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
      return new Map();
    }
    const known = this._files.get(file);
    if (known?.mtimeMs === mtimeMs) {
      return known.actions;
    }
    const actions = new Map<string, Set<string>>();
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      for (const [fqn, groups] of Object.entries(this._object(json) ?? {})) {
        const group = this._object(this._object(groups)?.['actions']);
        if (group !== undefined) {
          actions.set(fqn, new Set(Object.keys(group).map((k) => k.split('#')[0] ?? k)));
        }
      }
    } catch {
      // A file being typed is often not JSON yet; it has no actions until it is.
    }
    this._files.set(file, { mtimeMs, actions });
    return actions;
  }

  private _object(value: unknown): Readonly<Record<string, unknown>> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }
}

/** The actions of the entities of a package, from its text files. */
export const entityActions: EntityActions = new EntityActionsImpl();
