import { DeveloperError, testResets } from '@leyyo/core';
import type { DataProtection, Protector } from '@leyyo/protect';
import type { EntityDocument } from './decorators.ts';
import type { EntityDefinition } from './meta.ts';

/**
 * The key under which `@leyyo/protect` keeps its `dataProtection` on `globalThis`
 * (`DATA_PROTECTION_KEY`); read here so `@leyyo/entity` never imports the optional peer.
 */
const DATA_PROTECTION_KEY = '@leyyo/protect/protection';

/**
 * Protects and unprotects the `@Encrypted` fields of a record with `@leyyo/protect`: a field's
 * value (any JSON) is written as the payload of its JSON text, with the purpose
 * `entity.<FQN>.<field>` and one nested purpose per isolation value (`tenant=t1`).
 * @internal
 */
class EncryptedFields {
  /** The protector of each encrypted field, by `<FQN>.<field>`; as many as such fields. */
  private readonly _protectors = new Map<string, Protector>();
  private readonly _names = new WeakMap<EntityDefinition, readonly string[]>();

  /** The encrypted fields of an entity; empty for most. */
  namesOf(def: EntityDefinition): readonly string[] {
    let names = this._names.get(def);
    if (names === undefined) {
      names = [...def.fields.values()].filter((f) => f.flags.isEncrypted).map((f) => f.name);
      this._names.set(def, names);
    }
    return names;
  }

  /**
   * Data protection is set up for an entity with encrypted fields: `@leyyo/protect` is loaded and
   * has a key store.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-protection`.
   */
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

  /** A copy of `doc` with its encrypted fields protected; `doc` itself without such fields. */
  seal(def: EntityDefinition, doc: EntityDocument): EntityDocument {
    return this._map(def, doc, undefined, (p, value) => p.protect(JSON.stringify(value)));
  }

  /**
   * A copy of `doc` with its encrypted fields unprotected. The isolation comes from the record's
   * own isolation fields, else from `iso` (a record read without them, through `select`).
   * @throws {ProtectedPayloadInvalidError} and the other errors of `@leyyo/protect` for a value that
   * is not a payload of its field, its entity and its isolation.
   */
  open(def: EntityDefinition, doc: EntityDocument, iso?: () => readonly string[]): EntityDocument {
    return this._map(
      def,
      doc,
      iso,
      (p, value) => JSON.parse(p.unprotect(typeof value === 'string' ? value : '')) as unknown,
    );
  }

  /** Forgets the protectors. Only for tests. */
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

  private _base(def: EntityDefinition, field: string): Protector {
    const key = `${def.fqn}.${field}`;
    let found = this._protectors.get(key);
    if (found === undefined) {
      this.assertProtection(def);
      const protection = this._protection();
      if (protection === undefined) {
        // Never: assertProtection threw above.
        return this._base(def, field);
      }
      found = protection.forPurpose(`entity.${key}`);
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
export const encryptedFields = new EncryptedFields();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.encrypted-fields', () => {
  encryptedFields.$testReset();
});
