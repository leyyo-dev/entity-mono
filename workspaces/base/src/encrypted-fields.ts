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

/** A stored document with the clear values of its encrypted fields protected (`sealClear`). */
interface ClearSealed {
  /** The document as it is written; `doc` itself when no field was protected. */
  readonly doc: EntityDocument;
  /** The fields whose clear values were protected. */
  readonly sealed: readonly string[];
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
/**
 * Protects and unprotects the `@Encrypted` fields of a record with `@leyyo/protect`: a field's
 * value (any JSON) is written as the payload of its JSON text, with the nested purposes `entity`,
 * `record`, the FQN and the field (a chain, whose parts `@leyyo/protect` keeps apart, so no FQN
 * with dots makes the purpose of another entity, field or kind of payload) and one more per
 * isolation value (`tenant=t1`; a value too long for a purpose as `tenant#sha256=<digest>`).
 * A payload written before 2026-12-02 has the one purpose `entity.<FQN>.<field>` instead and is
 * still read; it is written with the chain at the record's next write.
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
   * an `@Encrypted` field does, so its value never leaves the service in clear.
   * @throws {DeveloperError} `leyyo.entity.history-without-protection`.
   */
  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void;
  /**
   * The value of an `@InHistory` field as a lifecycle event carries it: the JSON text of the value
   * protected with the purpose `entity.history.<FQN>.<field>` and one nested purpose per isolation
   * value (`tenant=t1`; a value too long for a purpose as `tenant#sha256=<digest>`). The readers
   * of the events build this purpose, so it stays one text.
   */
  protectHistory(
    def: EntityDefinition,
    iso: readonly string[],
    field: string,
    value: unknown,
  ): string;
  /** A copy of `doc` with its encrypted fields protected; `doc` itself without such fields. */
  seal(def: EntityDefinition, doc: EntityDocument): EntityDocument;
  /**
   * A copy of `doc` with its encrypted fields unprotected. The isolation comes from the record's
   * own isolation fields, else from `iso` (a record read without them, through `select`).
   * @throws {ProtectedPayloadInvalidError} and the other errors of `@leyyo/protect` for a value that
   * is not a payload of its field, its entity and its isolation.
   */
  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument;
  /**
   * Protects the values of the encrypted fields of a stored record that are not payloads yet,
   * written before the field became `@Encrypted`, with the purposes of a write (`seal`, the
   * record's own isolation values). A value of the form of a payload is never protected again: it
   * stays, also when it opens with no purpose of the record (then it is named in `unsure`).
   * `null` and missing values stay. Never reads out a clear value.
   */
  sealClear(def: EntityDefinition, doc: EntityDocument): ClearSealed;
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
    return this._map(def, doc, undefined, (p) => (value) => p.protect(JSON.stringify(value)));
  }

  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument {
    return this._map(def, doc, iso, (p, legacy) => (value) => {
      const payload = typeof value === 'string' ? value : '';
      let text: string;
      try {
        text = p.unprotect(payload);
      } catch (e) {
        if (!(e instanceof Error) || e.name !== PAYLOAD_INVALID) {
          throw e;
        }
        try {
          // A payload written before the purposes became a chain.
          text = legacy().unprotect(payload);
        } catch {
          throw e;
        }
      }
      return JSON.parse(text) as unknown;
    });
  }

  sealClear(def: EntityDefinition, doc: EntityDocument): ClearSealed {
    const sealed: string[] = [];
    const unsure: string[] = [];
    const out = this._map(def, doc, undefined, (p, legacy, name) => (value) => {
      if (!this._isPayload(value)) {
        sealed.push(name);
        return p.protect(JSON.stringify(value));
      }
      if (!this._opens(p, value) && !this._opens(legacy(), value)) {
        unsure.push(name);
      }
      return value;
    });
    return { doc: sealed.length === 0 ? doc : out, sealed, unsure };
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
      const purpose = `${name}=${values[i] ?? ''}`;
      protector = protector.forPurpose(
        purpose.length <= PURPOSE_MAX
          ? purpose
          : `${name}#sha256=${createHash('sha256')
              .update(values[i] ?? '')
              .digest('hex')}`,
      );
    });
    return protector;
  }

  private _map(
    def: EntityDefinition,
    doc: EntityDocument,
    iso: (() => readonly string[]) | undefined,
    convert: (
      protector: Protector,
      legacy: () => Protector,
      name: string,
    ) => (value: unknown) => unknown,
  ): EntityDocument {
    const names = this.namesOf(def).filter((n) => doc[n] !== undefined && doc[n] !== null);
    if (names.length === 0) {
      return doc;
    }
    const out: EntityDocument = { ...doc };
    let fallback: readonly string[] | undefined;
    const values = def.isolation.map((name, i) => {
      const own = (doc[name] as { readonly id?: unknown } | undefined)?.id;
      if (typeof own === 'string' || typeof own === 'number') {
        return String(own);
      }
      fallback ??= iso?.() ?? [];
      return fallback[i] ?? '';
    });
    for (const name of names) {
      const protector = this._isolated(this._base(def, name, 'record'), def, values);
      const legacy = (): Protector => this._isolated(this._base(def, name, 'legacy'), def, values);
      out[name] = convert(protector, legacy, name)(doc[name]);
    }
    return out;
  }

  /**
   * The protector of a field: of its record (the chain `entity`, `record`, FQN, field), of its
   * history values (`entity.history.<FQN>.<field>`) or of a record payload written before
   * 2026-12-02 (`entity.<FQN>.<field>`, read only).
   */
  private _base(
    def: EntityDefinition,
    field: string,
    kind: 'record' | 'history' | 'legacy',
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
      found =
        kind === 'record'
          ? protection
              .forPurpose('entity')
              .forPurpose('record')
              .forPurpose(def.fqn)
              .forPurpose(field)
          : protection.forPurpose(
              `${kind === 'history' ? 'entity.history.' : 'entity.'}${def.fqn}.${field}`,
            );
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
