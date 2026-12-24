import { DeveloperError, fieldsOf, testResets, type AnyClass } from '@leyyo/core';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { DataProtection, Protector } from '@leyyo/protect';
import type { EntityDocument } from './decorators.ts';
import type { EntityDefinition } from './meta.ts';

/**
 * The key under which `@leyyo/protect` keeps its `dataProtection` on `globalThis`
 * (`DATA_PROTECTION_KEY`); read here so `@leyyo/entity` never imports the optional peer.
 */
const DATA_PROTECTION_KEY = '@leyyo/protect/protection';
/** The FQN of the pipe of `@Pii` of `@leyyo/core`. */
const PII_FQN = 'leyyo.core.Pii';
/** The FQN of the pipe of `@Secret` of `@leyyo/core`. */
const SECRET_FQN = 'leyyo.core.Secret';
/** The most characters of a purpose of `@leyyo/protect` (`PURPOSE_MAX`). */
const PURPOSE_MAX = 256;
/** The name of the error of `@leyyo/protect` for a payload that is not of the protector's purposes. */
const PAYLOAD_INVALID = 'ProtectedPayloadInvalidError';
/**
 * The errors of `@leyyo/protect` for a payload it can't read any more though it is one of its
 * purposes: an unknown or revoked key, an end that passed.
 */
const PAYLOAD_UNREADABLE: ReadonlySet<string> = new Set([
  'ProtectionKeyNotFoundError',
  'ProtectionKeyRevokedError',
  'ProtectedPayloadExpiredError',
]);
/** The version byte of a payload of `@leyyo/protect` (`PAYLOAD_VERSION` of its format). */
const PAYLOAD_VERSION = 1;
/**
 * The fewest bytes of a payload of `@leyyo/protect`: its header (33), the flags of its plaintext
 * (1) and its tag (16).
 */
const PAYLOAD_MIN_BYTES = 50;
/** A payload as text: base64url without padding. */
const PAYLOAD_TEXT = /^[A-Za-z0-9_-]+$/;

/** The internal field of the blind indexes of the searchable encrypted fields, by field. */
const BLIND = '_blind';

/** A stored document brought to the protection a write gives (`reseal`). */
interface Resealed {
  /** The document as it is written; `doc` itself when nothing changed. */
  readonly doc: EntityDocument;
  /** The fields whose clear values were protected. */
  readonly sealed: readonly string[];
  /** The fields whose payloads of older purposes were protected again with the record id. */
  readonly rebound: readonly string[];
  /** The searchable fields whose blind index was missing and was added. */
  readonly indexed: readonly string[];
  /**
   * The fields left as they are whose values have the form of a payload but open with no purpose
   * of the record (copied from another record, tenant or field, or a clear text of that form).
   */
  readonly unsure: readonly string[];
}

/** The `@InHistory` fields of an entity, and those whose values are carried protected. */
interface HistoryFields {
  readonly names: readonly string[];
  /** The `@Pii` and `@Encrypted` ones among them. */
  readonly protectedNames: ReadonlySet<string>;
}
/** The protectors of one encrypted field of one record. */
interface FieldProtectors {
  /** Of a write: the chain, the isolation values and the record id. */
  readonly current: Protector;
  /** Of the payloads written before, newest first, read only. */
  readonly older: () => readonly Protector[];
}

/**
 * Protects and unprotects the `@Encrypted` fields of a record with `@leyyo/protect`: a field's
 * value (any JSON) is written as the payload of its JSON text, with the nested purposes `entity`,
 * `record`, the FQN and the field (a chain, whose parts `@leyyo/protect` keeps apart, so no FQN
 * with dots makes the purpose of another entity, field or kind of payload), one more per
 * isolation value (`tenant=t1`; a value too long for a purpose as `tenant#sha256=<digest>`) and
 * last the record id (`id=42`, `id#sha256=<digest>` when too long; protect-5, 2026-12-18), so a
 * payload cannot be moved between two records of the same tenant. An older payload is still read:
 * the chain without the record id (2026-12-02 to 2026-12-18); it gets the full chain at the
 * record's next write or from `reseal` (`encryptStored`). A searchable field (`@Encrypted({ isSearchable: true })`,
 * protect-45) also keeps a blind index of its value in `_blind.<field>`, under the purposes
 * `entity`, `blind`, the FQN, the field and the isolation values, never the record id.
 * @internal
 */
export interface EncryptedFields {
  /** The encrypted fields of an entity; empty for most. */
  namesOf(def: EntityDefinition): readonly string[];
  /**
   * Data protection is set up for an entity with encrypted fields: `@leyyo/protect` is loaded and
   * has a key store.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-protection`.
   */
  assertProtection(def: EntityDefinition): void;
  /** The marks of `@leyyo/core` that keep a field's value from others: `@Pii`, `@Secret`. */
  personalMarksOf(cls: AnyClass, field: string): readonly string[];
  /**
   * The `@InHistory` fields of an entity, whose values its lifecycle events carry, and those of
   * them that are `@Pii` (of `@leyyo/core`) or `@Encrypted`: their values are carried protected.
   */
  historyOf(cls: AnyClass, def: EntityDefinition): HistoryFields;
  /**
   * The fields of an entity whose values never go to a copy outside the record (the search
   * document): the `@Encrypted` and `@Secret` ones, and the `@Pii` ones unless they are `@Search`
   * fields, a choice the entity made on purpose. A secret is never searched, `@Search` or not.
   */
  privateOf(cls: AnyClass, def: EntityDefinition): ReadonlySet<string>;
  /**
   * The fields of an entity whose clear values stay in the record: the `@Encrypted` and `@Secret`
   * ones. A computed lookup key never reads them, as no lookup field may be one: lookups go into
   * the refs of other records and into the shared lookup cache in clear.
   */
  sealedOf(cls: AnyClass, def: EntityDefinition): ReadonlySet<string>;
  /**
   * Data protection is set up for an entity whose lifecycle events carry protected values: an
   * `@InHistory` field that is `@Pii` or `@Encrypted` needs `@leyyo/protect` with a key store, as
   * an `@Encrypted` field does, so its value never leaves the service in clear. The repository
   * asks only once a reader keeps a history; without one no value leaves the record.
   * @throws {DeveloperError} `leyyo.entity.history-without-protection`.
   */
  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void;
  /**
   * The value of an `@InHistory` field as a lifecycle event carries it: the JSON text of the value
   * protected with the nested purposes `entity`, `history`, the FQN and the field, and one more per
   * isolation value (`tenant=t1`; a value too long for a purpose as `tenant#sha256=<digest>`). The
   * readers of the events build this chain.
   */
  protectHistory(
    def: EntityDefinition,
    iso: readonly string[],
    field: string,
    value: unknown,
  ): string;
  /**
   * A copy of `doc` with its encrypted fields protected and the blind indexes of the searchable
   * ones in `_blind`; `doc` itself without such fields.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-id` for a record without its id.
   */
  seal(def: EntityDefinition, doc: EntityDocument): EntityDocument;
  /**
   * A copy of `doc` with its encrypted fields unprotected and without `_blind`. The isolation
   * comes from the record's own isolation fields, else from `iso` (a record read without them,
   * through `select`).
   * @throws {ProtectedPayloadInvalidError} and the other errors of `@leyyo/protect` for a value that
   * is not a payload of its field, its entity, its isolation and its record.
   */
  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument;
  /**
   * Brings a stored record to the protection a write gives, with the record's own isolation
   * values: protects the values that are not payloads yet (written before the field became
   * `@Encrypted`), protects again the payloads of the older purposes (without the record id) and adds the blind index a searchable field lacks. A value of the form of a
   * payload that opens with no purpose of the record stays as it is and is named in `unsure`.
   * `null` and missing values stay. Never hands out a clear value.
   */
  reseal(def: EntityDefinition, doc: EntityDocument): Resealed;
  /**
   * The store condition of a list filter of a searchable encrypted field: `eq` and `in` look for
   * the blind indexes of the values under every key not revoked, `not-eq` and `not-in` for none of
   * them; `undefined` for another operator, which the caller refuses.
   */
  blindWhere(
    def: EntityDefinition,
    iso: readonly string[],
    field: string,
    op: string,
    values: readonly unknown[] | undefined,
  ): { readonly path: string; readonly op: 'in' | 'not-in'; readonly values: string[] } | undefined;
  /** Forgets the protectors. Only for tests. */
  $testReset(): void;
}

class EncryptedFieldsImpl implements EncryptedFields {
  /** The protector of each encrypted field, by `<FQN>.<field>`; as many as such fields. */
  private readonly _protectors = new Map<string, Protector>();
  private readonly _names = new WeakMap<EntityDefinition, readonly string[]>();
  private readonly _history = new WeakMap<EntityDefinition, HistoryFields>();
  private readonly _private = new WeakMap<EntityDefinition, ReadonlySet<string>>();
  private readonly _sealed = new WeakMap<EntityDefinition, ReadonlySet<string>>();

  namesOf(def: EntityDefinition): readonly string[] {
    let names = this._names.get(def);
    if (names === undefined) {
      names = [...def.fields.values()].filter((f) => f.flags.isEncrypted).map((f) => f.name);
      this._names.set(def, names);
    }
    return names;
  }

  personalMarksOf(cls: AnyClass, field: string): readonly string[] {
    const pipes = fieldsOf(cls)
      .filter((f) => f.name === field)
      .flatMap((f) => [...f.pipes.values()].flat().map((p) => p.spec.fqn));
    return [
      ...(pipes.includes(PII_FQN) ? ['@Pii'] : []),
      ...(pipes.includes(SECRET_FQN) ? ['@Secret'] : []),
    ];
  }

  assertProtection(def: EntityDefinition): void {
    const names = this.namesOf(def);
    if (names.length > 0 && this._protection()?.isConfigured !== true) {
      throw new DeveloperError(
        'leyyo.entity.encrypted-without-protection',
        `${def.fqn} has @Encrypted fields (${names.join(', ')}) but data protection is not set up`,
        {
          entity: def.fqn,
          fields: names,
          hint: 'An @Encrypted field is stored as a payload of @leyyo/protect; without its key ring nothing can be written or read.',
          fix: "Install @leyyo/protect (and @leyyo/protect-entity), import it and set its key store where the stores are set up: ProtectEntity.create().configure({ store: 'main' }).attach() of @leyyo/protect-entity (dataProtection.attachMemory() in a test), with PROTECT_MASTER_KEYS in the environment.",
        },
      );
    }
  }

  /** The `@Pii` fields of a class (the pipe of `@Pii` of `@leyyo/core`). */
  private _piiOf(cls: AnyClass): ReadonlySet<string> {
    return new Set(
      fieldsOf(cls)
        .filter((f) => [...f.pipes.values()].flat().some((p) => p.spec.fqn === PII_FQN))
        .map((f) => f.name),
    );
  }

  privateOf(cls: AnyClass, def: EntityDefinition): ReadonlySet<string> {
    let found = this._private.get(def);
    if (found === undefined) {
      // `def.fields` holds only the fields with an entity marker; a @Pii field may have none.
      const encrypted = [...def.fields.values()].filter((f) => f.flags.isEncrypted);
      const pii = [...this._piiOf(cls)].filter((n) => def.fields.get(n)?.search === undefined);
      const secret = fieldsOf(cls)
        .filter((f) => [...f.pipes.values()].flat().some((p) => p.spec.fqn === SECRET_FQN))
        .map((f) => f.name);
      found = new Set([...encrypted.map((f) => f.name), ...pii, ...secret]);
      this._private.set(def, found);
    }
    return found;
  }

  sealedOf(cls: AnyClass, def: EntityDefinition): ReadonlySet<string> {
    let found = this._sealed.get(def);
    if (found === undefined) {
      const secret = fieldsOf(cls)
        .filter((f) => [...f.pipes.values()].flat().some((p) => p.spec.fqn === SECRET_FQN))
        .map((f) => f.name);
      found = new Set([...this.namesOf(def), ...secret]);
      this._sealed.set(def, found);
    }
    return found;
  }

  historyOf(cls: AnyClass, def: EntityDefinition): HistoryFields {
    let found = this._history.get(def);
    if (found === undefined) {
      const names = [...def.fields.values()].filter((f) => f.flags.isInHistory).map((f) => f.name);
      const pii = this._piiOf(cls);
      const protectedNames = new Set(
        names.filter((n) => pii.has(n) || def.fields.get(n)?.flags.isEncrypted === true),
      );
      found = { names, protectedNames };
      this._history.set(def, found);
    }
    return found;
  }

  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void {
    const names = [...this.historyOf(cls, def).protectedNames];
    if (names.length > 0 && this._protection()?.isConfigured !== true) {
      throw new DeveloperError(
        'leyyo.entity.history-without-protection',
        `${def.fqn} has @InHistory fields with personal or encrypted values (${names.join(', ')}) but data protection is not set up`,
        {
          entity: def.fqn,
          fields: names,
          hint: 'The lifecycle events carry the values of @InHistory fields; a @Pii or @Encrypted value goes out only as a payload of @leyyo/protect.',
          fix: "Install @leyyo/protect, import it and set its key store where the stores are set up: ProtectEntity.create().configure({ store: 'main' }).attach() of @leyyo/protect-entity (dataProtection.attachMemory() in a test), with PROTECT_MASTER_KEYS in the environment; or drop @InHistory from these fields.",
        },
      );
    }
  }

  protectHistory(
    def: EntityDefinition,
    iso: readonly string[],
    field: string,
    value: unknown,
  ): string {
    const protector = this._isolated(
      this._base(def, field, 'history'),
      def,
      def.isolation.map((_, i) => iso[i] ?? ''),
    );
    return protector.protect(JSON.stringify(value));
  }

  seal(def: EntityDefinition, doc: EntityDocument): EntityDocument {
    const out = this._map(
      def,
      doc,
      undefined,
      (p) => (value) => p.current.protect(JSON.stringify(value)),
    );
    return this._withBlind(def, doc, out);
  }

  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument {
    const out = this._map(def, doc, iso, (p) => (value) => {
      const payload = typeof value === 'string' ? value : '';
      let text: string | undefined;
      try {
        text = p.current.unprotect(payload);
      } catch (e) {
        if (!(e instanceof Error) || e.name !== PAYLOAD_INVALID) {
          throw e;
        }
        // A payload written before the record id.
        for (const older of p.older()) {
          try {
            text = older.unprotect(payload);
            break;
          } catch {
            // the next older purpose
          }
        }
        if (text === undefined) {
          throw e;
        }
      }
      return JSON.parse(text) as unknown;
    });
    if (out[BLIND] === undefined) {
      return out;
    }
    const opened: EntityDocument = out === doc ? { ...doc } : out;
    Reflect.deleteProperty(opened, BLIND);
    return opened;
  }

  reseal(def: EntityDefinition, doc: EntityDocument): Resealed {
    const sealed: string[] = [];
    const rebound: string[] = [];
    const unsure: string[] = [];
    const out = this._map(def, doc, undefined, (p, name) => (value) => {
      if (!this._isPayload(value)) {
        sealed.push(name);
        return p.current.protect(JSON.stringify(value));
      }
      if (this._opens(p.current, value)) {
        return value;
      }
      const older = p.older().find((o) => this._opens(o, value));
      if (older === undefined) {
        unsure.push(name);
        return value;
      }
      try {
        const again = p.current.protect(older.unprotect(value));
        rebound.push(name);
        return again;
      } catch (e) {
        // Its key is unknown or revoked, or its end passed: it stays as it is.
        if (e instanceof Error && PAYLOAD_UNREADABLE.has(e.name)) {
          return value;
        }
        throw e;
      }
    });
    const indexed = this._missingBlind(def, doc).filter((n) => !unsure.includes(n));
    if (sealed.length + rebound.length + indexed.length === 0) {
      return { doc, sealed, rebound, indexed, unsure };
    }
    let next = out;
    if (indexed.length > 0) {
      try {
        // The index is made of the clear value; a field that can't be opened gets none.
        next = this._withBlind(def, this.open(def, out), out);
      } catch (e) {
        if (!(e instanceof Error) || !PAYLOAD_UNREADABLE.has(e.name)) {
          throw e;
        }
        return {
          doc: sealed.length + rebound.length === 0 ? doc : out,
          sealed,
          rebound,
          indexed: [],
          unsure,
        };
      }
    }
    return { doc: next, sealed, rebound, indexed, unsure };
  }

  blindWhere(
    def: EntityDefinition,
    iso: readonly string[],
    field: string,
    op: string,
    values: readonly unknown[] | undefined,
  ):
    { readonly path: string; readonly op: 'in' | 'not-in'; readonly values: string[] } | undefined {
    const negated = op === 'not-eq' || op === 'not-in';
    if (!['eq', 'in', 'not-eq', 'not-in'].includes(op)) {
      return undefined;
    }
    const protector = this._blindProtector(
      def,
      field,
      def.isolation.map((_, i) => iso[i] ?? ''),
    );
    return {
      path: `${BLIND}.${field}`,
      op: negated ? 'not-in' : 'in',
      values: [...new Set((values ?? []).flatMap((v) => protector.blindAll(JSON.stringify(v))))],
    };
  }

  $testReset(): void {
    this._protectors.clear();
  }

  /**
   * Whether a stored value has the form of a payload of `@leyyo/protect`: base64url text of its
   * version and at least its fewest bytes. A JSON value of another type, or a text of another
   * form, is a clear value.
   */
  private _isPayload(value: unknown): value is string {
    if (
      typeof value !== 'string' ||
      value.length < Math.ceil((PAYLOAD_MIN_BYTES * 4) / 3) ||
      !PAYLOAD_TEXT.test(value)
    ) {
      return false;
    }
    return Buffer.from(value.slice(0, 4), 'base64url')[0] === PAYLOAD_VERSION;
  }

  /**
   * Whether a payload is one of the protector's purposes: it opens, or its key is unknown or
   * revoked, or its end passed. Only `ProtectedPayloadInvalidError` says it is not.
   */
  private _opens(protector: Protector, payload: string): boolean {
    try {
      protector.unprotect(payload);
      return true;
    } catch (e) {
      if (e instanceof Error && e.name === PAYLOAD_INVALID) {
        return false;
      }
      if (e instanceof Error && PAYLOAD_UNREADABLE.has(e.name)) {
        return true;
      }
      throw e;
    }
  }

  /**
   * The protector narrowed by the isolation values: one purpose each, `tenant=t1`. A value that
   * would pass the purpose limit of `@leyyo/protect` goes in as its SHA-256, `tenant#sha256=...`,
   * which no purpose of a value itself (`tenant=...`) equals.
   */
  private _isolated(base: Protector, def: EntityDefinition, values: readonly string[]): Protector {
    let protector = base;
    def.isolation.forEach((name, i) => {
      protector = protector.forPurpose(this._purposeOf(name, values[i] ?? ''));
    });
    return protector;
  }

  private _map(
    def: EntityDefinition,
    doc: EntityDocument,
    iso: (() => readonly string[]) | undefined,
    convert: (protectors: FieldProtectors, name: string) => (value: unknown) => unknown,
  ): EntityDocument {
    const names = this.namesOf(def).filter((n) => doc[n] !== undefined && doc[n] !== null);
    if (names.length === 0) {
      return doc;
    }
    const out: EntityDocument = { ...doc };
    const values = this._isolationOf(def, doc, iso);
    const id = this._idOf(def, doc);
    for (const name of names) {
      const unbound = this._isolated(this._base(def, name, 'record'), def, values);
      const protectors: FieldProtectors = {
        current: unbound.forPurpose(this._purposeOf('id', id)),
        older: () => [unbound],
      };
      out[name] = convert(protectors, name)(doc[name]);
    }
    return out;
  }

  /** The isolation values of a record: its own isolation fields, else `iso`. */
  private _isolationOf(
    def: EntityDefinition,
    doc: EntityDocument,
    iso: (() => readonly string[]) | undefined,
  ): string[] {
    let fallback: readonly string[] | undefined;
    return def.isolation.map((name, i) => {
      const own = (doc[name] as { readonly id?: unknown } | undefined)?.id;
      if (typeof own === 'string' || typeof own === 'number') {
        return String(own);
      }
      fallback ??= iso?.() ?? [];
      return fallback[i] ?? '';
    });
  }

  /**
   * The id of a record, whose payloads are bound to it.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-id`.
   */
  private _idOf(def: EntityDefinition, doc: EntityDocument): string {
    const id = doc['id'];
    if (typeof id !== 'string' && typeof id !== 'number') {
      throw new DeveloperError(
        'leyyo.entity.encrypted-without-id',
        `A record of ${def.fqn} is sealed or opened without its id`,
        {
          entity: def.fqn,
          hint: 'The payload of an @Encrypted field is bound to the record id, so it cannot be moved to another record; it is made and read with the id.',
          fix: 'Read and write the record with its id: a select of a list always takes id.',
        },
      );
    }
    return String(id);
  }

  /**
   * One purpose of a name and a value, `name=value`; a value that would pass the purpose limit of
   * `@leyyo/protect` as its SHA-256, `name#sha256=...`, which no purpose of a value itself equals.
   */
  private _purposeOf(name: string, value: string): string {
    const purpose = `${name}=${value}`;
    return purpose.length <= PURPOSE_MAX
      ? purpose
      : `${name}#sha256=${createHash('sha256').update(value).digest('hex')}`;
  }

  /** The searchable encrypted fields of an entity. */
  private _searchable(def: EntityDefinition): string[] {
    return [...def.fields.values()]
      .filter((f) => f.flags.isEncrypted && f.flags.isEncryptedSearchable)
      .map((f) => f.name);
  }

  /** The searchable fields of a stored record with a value but no blind index. */
  private _missingBlind(def: EntityDefinition, doc: EntityDocument): string[] {
    const blind = (doc[BLIND] ?? {}) as Readonly<Record<string, unknown>>;
    return this._searchable(def).filter(
      (n) => doc[n] !== undefined && doc[n] !== null && typeof blind[n] !== 'string',
    );
  }

  /**
   * `sealed` with `_blind` made of the clear values of `clear`: an index per searchable field with
   * a value; no `_blind` when none has one.
   */
  private _withBlind(
    def: EntityDefinition,
    clear: EntityDocument,
    sealed: EntityDocument,
  ): EntityDocument {
    const names = this._searchable(def);
    if (names.length === 0) {
      return sealed;
    }
    const values = this._isolationOf(def, clear, undefined);
    const blind: Record<string, string> = {};
    for (const name of names) {
      const value = clear[name];
      if (value !== undefined && value !== null) {
        blind[name] = this._blindProtector(def, name, values).blind(JSON.stringify(value));
      }
    }
    const out: EntityDocument = sealed === clear ? { ...sealed } : sealed;
    if (Object.keys(blind).length === 0) {
      Reflect.deleteProperty(out, BLIND);
    } else {
      out[BLIND] = blind;
    }
    return out;
  }

  /** The protector of the blind index of a field, narrowed by the isolation values. */
  private _blindProtector(
    def: EntityDefinition,
    field: string,
    values: readonly string[],
  ): Protector {
    return this._isolated(this._base(def, field, 'blind'), def, values);
  }

  /**
   * The protector of a field: of its record (the chain `entity`, `record`, FQN, field; the
   * isolation values and the record id follow), of its blind index (`entity`, `blind`, FQN,
   * field), of its history values (`entity`, `history`, FQN, field; the isolation values follow).
   */
  private _base(
    def: EntityDefinition,
    field: string,
    kind: 'record' | 'blind' | 'history',
  ): Protector {
    const key = `${kind}:${def.fqn}.${field}`;
    let found = this._protectors.get(key);
    if (found === undefined) {
      if (kind !== 'history') {
        this.assertProtection(def);
      }
      const protection = this._protection();
      if (protection?.isConfigured !== true) {
        throw new DeveloperError(
          'leyyo.entity.encrypted-without-protection',
          `${def.fqn}.${field} needs data protection, which is not set up`,
          {
            entity: def.fqn,
            fields: [field],
            hint: 'An @Encrypted field, and a @Pii or @Encrypted field in the history, is written as a payload of @leyyo/protect; without its key ring nothing can be written or read.',
            fix: "Install @leyyo/protect, import it and set its key store where the stores are set up: ProtectEntity.create().configure({ store: 'main' }).attach() of @leyyo/protect-entity (dataProtection.attachMemory() in a test), with PROTECT_MASTER_KEYS in the environment.",
          },
        );
      }
      found = protection
        .forPurpose('entity')
        .forPurpose(kind)
        .forPurpose(def.fqn)
        .forPurpose(field);
      this._protectors.set(key, found);
    }
    return found;
  }

  private _protection(): DataProtection | undefined {
    return (globalThis as Record<symbol, unknown>)[Symbol.for(DATA_PROTECTION_KEY)] as
      DataProtection | undefined;
  }
}

/**
 * The encrypted fields of the entities.
 * @internal
 */
export const encryptedFields: EncryptedFields = new EncryptedFieldsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.encrypted-fields', () => {
  encryptedFields.$testReset();
});
