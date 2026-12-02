import { DeveloperError, fieldsOf, testResets, type AnyClass } from '@leyyo/core';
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

/** The `@InHistory` fields of an entity, and those whose values are carried protected. */
interface HistoryFields {
  readonly names: readonly string[];
  /** The `@Pii` and `@Encrypted` ones among them. */
  readonly protectedNames: ReadonlySet<string>;
}
/**
 * Protects and unprotects the `@Encrypted` fields of a record with `@leyyo/protect`: a field's
 * value (any JSON) is written as the payload of its JSON text, with the purpose
 * `entity.<FQN>.<field>` and one nested purpose per isolation value (`tenant=t1`).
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
   * Data protection is set up for an entity whose lifecycle events carry protected values: an
   * `@InHistory` field that is `@Pii` or `@Encrypted` needs `@leyyo/protect` with a key store, as
   * an `@Encrypted` field does, so its value never leaves the service in clear.
   * @throws {DeveloperError} `leyyo.entity.history-without-protection`.
   */
  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void;
  /**
   * The value of an `@InHistory` field as a lifecycle event carries it: the JSON text of the value
   * protected with the purpose `entity.history.<FQN>.<field>` and one nested purpose per isolation
   * value (`tenant=t1`), as `@Encrypted` does for the record.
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
  /** Forgets the protectors. Only for tests. */
  $testReset(): void;
}

class EncryptedFieldsImpl implements EncryptedFields {
  /** The protector of each encrypted field, by `<FQN>.<field>`; as many as such fields. */
  private readonly _protectors = new Map<string, Protector>();
  private readonly _names = new WeakMap<EntityDefinition, readonly string[]>();
  private readonly _history = new WeakMap<EntityDefinition, HistoryFields>();
  private readonly _private = new WeakMap<EntityDefinition, ReadonlySet<string>>();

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
          fix: 'Install @leyyo/protect (and @leyyo/protect-entity), import it and set its key store where the stores are set up: dataProtection.configure({ store: new EntityKeyStore() }), with PROTECT_MASTER_KEYS in the environment.',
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
          fix: 'Install @leyyo/protect, import it and set its key store where the stores are set up: dataProtection.configure({ store: new EntityKeyStore() }), with PROTECT_MASTER_KEYS in the environment; or drop @InHistory from these fields.',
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
    let protector = this._base(def, field, 'entity.history.');
    def.isolation.forEach((name, i) => {
      protector = protector.forPurpose(`${name}=${iso[i] ?? ''}`);
    });
    return protector.protect(JSON.stringify(value));
  }

  seal(def: EntityDefinition, doc: EntityDocument): EntityDocument {
    return this._map(def, doc, undefined, (p, value) => p.protect(JSON.stringify(value)));
  }

  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument {
    return this._map(
      def,
      doc,
      iso,
      (p, value) => JSON.parse(p.unprotect(typeof value === 'string' ? value : '')) as unknown,
    );
  }

  $testReset(): void {
    this._protectors.clear();
  }

  private _map(
    def: EntityDefinition,
    doc: EntityDocument,
    iso: (() => readonly string[]) | undefined,
    convert: (protector: Protector, value: unknown) => unknown,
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
      let protector = this._base(def, name);
      def.isolation.forEach((isoName, i) => {
        protector = protector.forPurpose(`${isoName}=${values[i] ?? ''}`);
      });
      out[name] = convert(protector, doc[name]);
    }
    return out;
  }

  /** The protector of a field under a purpose prefix: `entity.` for records, `entity.history.`. */
  private _base(def: EntityDefinition, field: string, prefix = 'entity.'): Protector {
    const key = `${prefix}${def.fqn}.${field}`;
    let found = this._protectors.get(key);
    if (found === undefined) {
      if (prefix === 'entity.') {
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
            fix: 'Install @leyyo/protect, import it and set its key store where the stores are set up: dataProtection.configure({ store: new EntityKeyStore() }), with PROTECT_MASTER_KEYS in the environment.',
          },
        );
      }
      found = protection.forPurpose(key);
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
