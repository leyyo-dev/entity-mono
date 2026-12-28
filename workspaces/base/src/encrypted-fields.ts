import {
  DeveloperError,
  fieldsOf,
  logger,
  testResets,
  type AnyClass,
  type FieldSpec,
} from '@leyyo/core';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { DataProtection, Protector } from '@leyyo/protect';
import type { EntityDocument } from './decorators.ts';
import type { EntityDefinition } from './meta.ts';
import type { EntityFieldHistory } from './search.ts';
import { searchCopy, secretCopy } from './search-copy.ts';
import { SYSTEM_FIELDS } from './system-fields.ts';
import { FQN } from './leyyo/namespace.ts';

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

/** The least time between two log lines about the clear values of one field, in milliseconds. */
const CLEAR_LOG_MS = 60_000;

const log = logger.named(FQN.of('EncryptedFields'));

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
  /** The fields left as they are whose key is unknown or revoked, or whose end passed. */
  readonly unreadable: readonly string[];
}

/** The fields of an entity whose values a history gets, and those carried protected. */
interface HistoryFields {
  readonly names: readonly string[];
  /** The `@Encrypted` ones among them, and those with a `@Pii` value or a kept secret in them. */
  readonly protectedNames: ReadonlySet<string>;
  /** Those whose values go as a mask (`@MaskHistory`). */
  readonly maskedNames: ReadonlySet<string>;
  /** Those whose DTO holds a `@Secret` field, which is left out of the value; how each is typed. */
  readonly partial: ReadonlyMap<string, FieldSpec>;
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
  /**
   * The marks of `@leyyo/core` that keep a field's value from others: `@Pii`, `@Secret`, on the
   * field or on a field of a DTO inside it, at any depth.
   */
  personalMarksOf(cls: AnyClass, field: string): readonly string[];
  /**
   * The fields of an entity whose values its lifecycle events carry: every declared one, but those
   * with `@IgnoreHistory` and the `@Secret` ones without `@MaskHistory` or `@KeepHistory`; the id,
   * the isolation, the dates and the users stand in the event. How each is carried: protected (the
   * `@Encrypted` ones and those that are, or hold a DTO with a field that is, `@Pii`, and the kept
   * secrets), masked, or without the `@Secret` fields of its DTO.
   */
  historyOf(cls: AnyClass, def: EntityDefinition): HistoryFields;
  /** What a history gets of the fields that say so, by name (`EntityModelInfo.history`). */
  historyMarksOf(cls: AnyClass, def: EntityDefinition): Record<string, EntityFieldHistory>;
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
   * history field that is or holds a `@Pii` or `@Encrypted` value or a kept `@Secret` one needs `@leyyo/protect` with a key store, as
   * an `@Encrypted` field does, so its value never leaves the service in clear. The repository
   * asks only once a reader keeps a history; without one no value leaves the record.
   * @throws {DeveloperError} `leyyo.entity.history-without-protection`.
   */
  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void;
  /**
   * The value of a field as a lifecycle event carries it: the JSON text of the value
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
   * through `select`). A value that is no payload is refused and logged, or, for a field with
   * `acceptsClear`, taken as it is and counted in a warning. With `onUnopened` a field that can't
   * be opened is left out of the copy and handed there instead of ending the read.
   * @throws {ProtectedPayloadInvalidError} and the other errors of `@leyyo/protect` for a value that
   * is not a payload of its field, its entity, its isolation and its record.
   */
  open(
    def: EntityDefinition,
    doc: EntityDocument,
    iso?: () => readonly string[],
    onUnopened?: (field: string, error: Error) => void,
  ): EntityDocument;
  /** The fields with `@Encrypted({ acceptsClear: true })`. */
  clearAcceptedOf(def: EntityDefinition): readonly string[];
  /** Whether a stored record holds a clear value in a field with `acceptsClear`. */
  hasAcceptedClear(def: EntityDefinition, doc: EntityDocument): boolean;
  /**
   * Brings a stored record to the protection a write gives, with the record's own isolation
   * values: protects the values that are not payloads yet (written before the field became
   * `@Encrypted`), protects again the payloads of the older purposes (without the record id) and adds the blind
   * index a searchable field lacks. A value of the form of a payload that opens with no purpose of
   * the record stays as it is and is named in `unsure`, one whose key is gone in `unreadable`; the
   * other fields of the record are brought up to date all the same.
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
  private readonly _accepted = new WeakMap<EntityDefinition, readonly string[]>();
  /** The clear values met in each field, by `<FQN>.<field>`, and when they were last logged. */
  private readonly _clearSeen = new Map<string, { count: number; loggedAt: number }>();

  namesOf(def: EntityDefinition): readonly string[] {
    let names = this._names.get(def);
    if (names === undefined) {
      names = [...def.fields.values()].filter((f) => f.flags.isEncrypted).map((f) => f.name);
      this._names.set(def, names);
    }
    return names;
  }

  personalMarksOf(cls: AnyClass, field: string): readonly string[] {
    return fieldsOf(cls)
      .filter((f) => f.name === field)
      .flatMap((f) => searchCopy.marksOf(f));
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
      // Who, when and which record it is stand in the event itself; `_revision` and the like are
      // the repository's.
      const own = new Set([...SYSTEM_FIELDS, ...def.isolation]);
      const specs = new Map(fieldsOf(cls).map((f) => [f.name, f]));
      const isMasked = (n: string): boolean => def.fields.get(n)?.flags.isHistoryMasked === true;
      const isKept = (n: string): boolean => def.fields.get(n)?.historyReason !== undefined;
      const names = [...new Set([...specs.keys(), ...def.fields.keys()])].filter((n) => {
        const spec = specs.get(n);
        return (
          !n.startsWith('_') &&
          !own.has(n) &&
          // A field of a part (`@EntityPart`) goes with the top-level field it is in.
          def.fields.get(n)?.part === undefined &&
          def.fields.get(n)?.flags.isHistoryIgnored !== true &&
          (spec === undefined || !secretCopy.isPrivate(spec) || isMasked(n) || isKept(n))
        );
      });
      const maskedNames = new Set(names.filter(isMasked));
      const open = names.filter((n) => !maskedNames.has(n));
      const protectedNames = new Set(
        open.filter((n) => {
          const marks = this.personalMarksOf(cls, n);
          return (
            def.fields.get(n)?.flags.isEncrypted === true ||
            marks.includes('@Pii') ||
            (marks.length > 0 && isKept(n))
          );
        }),
      );
      const partial = new Map(
        open.flatMap((n): [string, FieldSpec][] => {
          const spec = specs.get(n);
          return spec === undefined || isKept(n) || secretCopy.marksOf(spec).length === 0
            ? []
            : [[n, spec]];
        }),
      );
      found = { names, protectedNames, maskedNames, partial };
      this._history.set(def, found);
    }
    return found;
  }

  historyMarksOf(cls: AnyClass, def: EntityDefinition): Record<string, EntityFieldHistory> {
    const { names, maskedNames } = this.historyOf(cls, def);
    const secrets = fieldsOf(cls)
      .filter((f) => secretCopy.isPrivate(f))
      .map((f) => f.name);
    const out: Record<string, EntityFieldHistory> = {};
    for (const name of new Set([...def.fields.keys(), ...secrets])) {
      const field = def.fields.get(name);
      if (maskedNames.has(name)) {
        out[name] = { mode: 'masked' };
      } else if (field?.historyReason !== undefined) {
        out[name] = { mode: 'kept', reason: field.historyReason };
      } else if (
        !names.includes(name) &&
        (field?.flags.isHistoryIgnored === true || secrets.includes(name))
      ) {
        out[name] = { mode: 'never' };
      }
    }
    return out;
  }

  assertHistoryProtection(cls: AnyClass, def: EntityDefinition): void {
    const names = [...this.historyOf(cls, def).protectedNames];
    if (names.length > 0 && this._protection()?.isConfigured !== true) {
      throw new DeveloperError(
        'leyyo.entity.history-without-protection',
        `${def.fqn} keeps a history of fields with personal, secret or encrypted values (${names.join(', ')}) but data protection is not set up`,
        {
          entity: def.fqn,
          fields: names,
          hint: 'The lifecycle events carry the values of every field without @IgnoreHistory; a @Pii or @Encrypted value, also inside a DTO, and a @Secret one with @KeepHistory go out only as a payload of @leyyo/protect.',
          fix: "Install @leyyo/protect, import it and set its key store where the stores are set up: ProtectEntity.create().configure({ store: 'main' }).attach() of @leyyo/protect-entity (dataProtection.attachMemory() in a test), with PROTECT_MASTER_KEYS in the environment; or put @IgnoreHistory or @MaskHistory on these fields, so no history gets their values.",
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

  open(
    def: EntityDefinition,
    doc: EntityDocument,
    iso?: () => readonly string[],
    onUnopened?: (field: string, error: Error) => void,
  ): EntityDocument {
    const accepted = this.clearAcceptedOf(def);
    const unopened: string[] = [];
    const out = this._map(def, doc, iso, (p, name) => (value) => {
      if (!this._isPayload(value)) {
        const isAccepted = accepted.includes(name);
        this._noteClear(def, name, isAccepted);
        if (isAccepted) {
          return value;
        }
      }
      try {
        return this._unprotect(p, typeof value === 'string' ? value : '');
      } catch (e) {
        if (onUnopened === undefined || !(e instanceof Error) || !this._isUnopened(e)) {
          throw e;
        }
        onUnopened(name, e);
        unopened.push(name);
        return undefined;
      }
    });
    if (out[BLIND] === undefined && unopened.length === 0) {
      return out;
    }
    const opened: EntityDocument = out === doc ? { ...doc } : out;
    for (const name of [BLIND, ...unopened]) {
      Reflect.deleteProperty(opened, name);
    }
    return opened;
  }

  clearAcceptedOf(def: EntityDefinition): readonly string[] {
    let found = this._accepted.get(def);
    if (found === undefined) {
      found = this.namesOf(def).filter(
        (n) => def.fields.get(n)?.flags.isEncryptedClearAccepted === true,
      );
      this._accepted.set(def, found);
    }
    return found;
  }

  hasAcceptedClear(def: EntityDefinition, doc: EntityDocument): boolean {
    return this.clearAcceptedOf(def).some(
      (n) => doc[n] !== undefined && doc[n] !== null && !this._isPayload(doc[n]),
    );
  }

  reseal(def: EntityDefinition, doc: EntityDocument): Resealed {
    const sealed: string[] = [];
    const rebound: string[] = [];
    const unsure: string[] = [];
    const unreadable: string[] = [];
    /** The clear values of the searchable fields that need an index. */
    const toIndex: Record<string, unknown> = {};
    const missing = this._missingBlind(def, doc);
    const searchable = this._searchable(def);
    const out = this._map(def, doc, undefined, (p, name) => (value) => {
      if (!this._isPayload(value)) {
        sealed.push(name);
        if (searchable.includes(name)) {
          toIndex[name] = value;
        }
        return p.current.protect(JSON.stringify(value));
      }
      const found = this._textOf(p, value);
      if (typeof found === 'string') {
        (found === 'invalid' ? unsure : unreadable).push(name);
        return value;
      }
      if (missing.includes(name)) {
        toIndex[name] = JSON.parse(found.text) as unknown;
      }
      if (found.isCurrent) {
        return value;
      }
      rebound.push(name);
      return p.current.protect(found.text);
    });
    const indexed = missing.filter((n) => n in toIndex);
    const found = { sealed, rebound, indexed, unsure, unreadable };
    if (sealed.length + rebound.length + indexed.length === 0) {
      return { doc, ...found };
    }
    // Only the fields that need one: a field that can't be opened keeps the others from nothing.
    const blind = this._blindOf(def, doc, toIndex);
    return {
      doc:
        Object.keys(blind).length === 0
          ? out
          : { ...out, [BLIND]: { ...(doc[BLIND] as object | undefined), ...blind } },
      ...found,
    };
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
    this._clearSeen.clear();
  }

  /**
   * The value of a payload of the record's purposes, the current ones first.
   * @throws {Error} that of the current purposes when none opens it.
   */
  private _unprotect(p: FieldProtectors, payload: string): unknown {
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
  }

  /** Whether an error is about the one payload, not about the setup of the protection. */
  private _isUnopened(e: Error): boolean {
    return e.name === PAYLOAD_INVALID || PAYLOAD_UNREADABLE.has(e.name);
  }

  /**
   * Counts a clear value met in an encrypted field and logs the count, the first one at once and
   * then at most once per `CLEAR_LOG_MS`: every read of such a record meets it again.
   */
  private _noteClear(def: EntityDefinition, field: string, isAccepted: boolean): void {
    const key = `${def.fqn}.${field}`;
    const seen = this._clearSeen.get(key) ?? { count: 0, loggedAt: -Infinity };
    this._clearSeen.set(key, seen);
    seen.count++;
    const now = performance.now();
    if (now - seen.loggedAt < CLEAR_LOG_MS) {
      return;
    }
    seen.loggedAt = now;
    const params = { entity: def.fqn, field, count: seen.count };
    if (isAccepted) {
      log.warn('clear values of an encrypted field are accepted, unauthenticated', {
        ...params,
        fix: 'Run encryptStored() (or a worker with encryptsStored), then remove acceptsClear from @Encrypted.',
      });
    } else {
      log.error('a stored value of an encrypted field is not encrypted; it cannot be read', {
        ...params,
        fix: 'Run encryptStored() (or a worker with encryptsStored); set @Encrypted({ acceptsClear: true }) until it is done to keep such records readable.',
      });
    }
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
   * The JSON text of a payload and whether the current purposes gave it; `unreadable` when it is of
   * the record but its key is unknown or revoked, or its end passed; `invalid` when it is of no
   * purpose of the record.
   */
  private _textOf(
    p: FieldProtectors,
    payload: string,
  ): { readonly text: string; readonly isCurrent: boolean } | 'invalid' | 'unreadable' {
    for (const protectors of [() => [p.current], p.older]) {
      for (const protector of protectors()) {
        try {
          return { text: protector.unprotect(payload), isCurrent: protector === p.current };
        } catch (e) {
          if (e instanceof Error && PAYLOAD_UNREADABLE.has(e.name)) {
            return 'unreadable';
          }
          if (!(e instanceof Error) || e.name !== PAYLOAD_INVALID) {
            throw e;
          }
        }
      }
    }
    return 'invalid';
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
    const blind = this._blindOf(
      def,
      clear,
      Object.fromEntries(names.map((name) => [name, clear[name]])),
    );
    const out: EntityDocument = sealed === clear ? { ...sealed } : sealed;
    if (Object.keys(blind).length === 0) {
      Reflect.deleteProperty(out, BLIND);
    } else {
      out[BLIND] = blind;
    }
    return out;
  }

  /** The blind indexes of the values of `clear` that have one, of the record `doc`. */
  private _blindOf(
    def: EntityDefinition,
    doc: EntityDocument,
    clear: Readonly<Record<string, unknown>>,
  ): Record<string, string> {
    const blind: Record<string, string> = {};
    for (const [name, value] of Object.entries(clear)) {
      if (value !== undefined && value !== null) {
        blind[name] = this._blindProtector(def, name, this._isolationOf(def, doc, undefined)).blind(
          JSON.stringify(value),
        );
      }
    }
    return blind;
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
