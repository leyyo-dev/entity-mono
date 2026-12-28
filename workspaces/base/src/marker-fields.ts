import { registry, type AnyClass } from '@leyyo/core';

/**
 * The record markers of `@leyyo/security` (`@Owner`, `@Parent`, `@Classification`, `@Boundary`,
 * `@ContainsRecord`), read through the registry of `@leyyo/core` by their tag and FQN, so the entity does
 * not depend on the security package.
 */
const TAG = 'record-marker';
const OWNER = 'leyyo.security.Owner';
const PARENT = 'leyyo.security.Parent';
const CONTAINS = 'leyyo.security.ContainsRecord';

/** The fields of a record class that carry a record marker. */
interface MarkedFields {
  /** Every field with a record marker: the owner, the parent, the classification, the boundaries. */
  readonly all: readonly string[];
  /** The field of the owner (`@Owner`). */
  readonly owner: string | undefined;
  /** The field of the parent record (`@Parent`). */
  readonly parent: string | undefined;
}

/** Whether a ref is a class (has a prototype of its own) rather than a function giving one. */
const classOf = (ref: unknown): unknown =>
  typeof ref === 'function' &&
  !(Object.prototype.hasOwnProperty.call(ref, 'prototype') && ref.prototype !== undefined)
    ? (ref as () => unknown)()
    : ref;

/** Reads the record markers of entity classes. */
class MarkerFields {
  private readonly _cache = new WeakMap<AnyClass, MarkedFields>();

  /** The marked fields of the class, with those of its parents; read once, then kept. */
  of(cls: AnyClass): MarkedFields {
    let fields = this._cache.get(cls);
    if (fields === undefined) {
      const entries = registry.decoratorsOf(cls, { tags: [TAG] });
      const member = (fqn: string): string | undefined =>
        entries.find((e) => e.def.fqn === fqn && e.member !== undefined)?.member;
      fields = Object.freeze({
        all: Object.freeze([
          ...new Set(entries.flatMap((e) => (e.member === undefined ? [] : [e.member]))),
        ]),
        owner: member(OWNER),
        parent: member(PARENT),
      });
      this._cache.set(cls, fields);
    }
    return fields;
  }

  /** The classes among `candidates` that may contain records of `cls` (`@ContainsRecord(cls)`). */
  containersOf(cls: AnyClass, candidates: readonly AnyClass[]): AnyClass[] {
    return candidates.filter((c) =>
      registry
        .decoratorsOf(c, { tags: [TAG] })
        .some(
          (e) => e.def.fqn === CONTAINS && e.member === undefined && classOf(e.options) === cls,
        ),
    );
  }
}

/** The reader of the record markers. */
export const markerFields: MarkerFields = new MarkerFields();
