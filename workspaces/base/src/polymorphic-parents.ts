import { getFqn, urnTool } from '@leyyo/core';
import type { EntityDefinition, EntityField } from './meta.ts';
import { lookupSources } from './relations.ts';
import { repositories } from './repositories.ts';

/** The entity and the id (or code) a URN of a polymorphic parent names. */
export interface ParentRef {
  /** The FQN of the parent's entity. */
  readonly entity: string;
  /** The single part after the FQN, decoded: the id, or a code going in. */
  readonly id: string;
}

/** A field of a repository of this service that stores a polymorphic parent it is deleted with. */
export interface ParentOwner {
  /** The FQN of the child's entity. */
  readonly owner: string;
  /** The parent field. */
  readonly field: string;
}

/**
 * The polymorphic parents (`@Polymorphic({ role: 'parent' })`, entity-827): a child stores the URN
 * of its parent as a text, `urnTool.of(fqn, id)` of `@leyyo/core` (`velo:shop:Order:42`). The URN
 * carries the id only, never the isolation values: the parent is in the child's isolation or
 * global, so the child's own isolation names it, and a URN never changes when a record is read in
 * another isolation.
 */
export interface PolymorphicParents {
  /** The parent fields of an entity. */
  fieldsOf(def: EntityDefinition): readonly EntityField[];
  /**
   * The FQNs a field's value may name: its closed `targets`, else every entity the service knows
   * (`lookupSources.entities()`: its repositories and its remotes), read at every call, so an
   * entity a unit brings later is a target at once.
   */
  targetsOf(field: EntityField): readonly string[];
  /**
   * The entity and the id of a URN: the longest target FQN it starts with, followed by exactly one
   * non-empty part (decoded); `undefined` for any other text, an entity outside the targets, or a
   * value that is no text.
   */
  parse(field: EntityField, urn: unknown): ParentRef | undefined;
  /** The URN of a record: `urnOf('velo.shop.Order', '42')` is `velo:shop:Order:42`. */
  urnOf(entity: string, id: string): string;
  /**
   * The parent fields of the repositories of this service that may name a record of `entity` and
   * are deleted with it (`onDelete: 'cascade'`).
   */
  ownersOf(entity: string): readonly ParentOwner[];
  /** The FQNs whose delete events a parent field of a repository of this service cascades with. */
  deleteSources(): readonly string[];
}

class PolymorphicParentsImpl implements PolymorphicParents {
  fieldsOf(def: EntityDefinition): readonly EntityField[] {
    return [...def.fields.values()].filter((f) => f.polymorphic?.role === 'parent');
  }

  targetsOf(field: EntityField): readonly string[] {
    const closed = field.polymorphic?.targets;
    if (closed === undefined) {
      return lookupSources.entities();
    }
    return closed().map((t) => (typeof t === 'string' ? t : (getFqn(t) ?? t.name)));
  }

  parse(field: EntityField, urn: unknown): ParentRef | undefined {
    if (typeof urn !== 'string' || urn === '') {
      return undefined;
    }
    let found: ParentRef | undefined;
    let length = 0;
    for (const entity of this.targetsOf(field)) {
      const parts = urnTool.partsOf(urn, entity);
      const id = parts?.length === 1 ? parts[0] : undefined;
      // The longest FQN wins: `velo.shop.Order` over a target named `velo.shop`.
      if (id !== undefined && id !== '' && entity.length > length) {
        found = { entity, id };
        length = entity.length;
      }
    }
    return found;
  }

  urnOf(entity: string, id: string): string {
    return urnTool.of(entity, id);
  }

  ownersOf(entity: string): readonly ParentOwner[] {
    return repositories.list().flatMap((repo) =>
      this.fieldsOf(repo.definition)
        .filter((f) => f.polymorphic?.onDelete === 'cascade' && this.targetsOf(f).includes(entity))
        .map((f) => ({ owner: repo.definition.fqn, field: f.name })),
    );
  }

  deleteSources(): readonly string[] {
    const out = new Set<string>();
    for (const repo of repositories.list()) {
      for (const field of this.fieldsOf(repo.definition)) {
        if (field.polymorphic?.onDelete === 'cascade') {
          this.targetsOf(field).forEach((t) => out.add(t));
        }
      }
    }
    return [...out];
  }
}

/** The polymorphic parents: their fields, targets and URNs, and the owners a deletion reaches. */
export const polymorphicParents: PolymorphicParents = new PolymorphicParentsImpl();
