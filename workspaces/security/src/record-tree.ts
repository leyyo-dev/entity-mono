import { registry, testResets, type AnyClass } from '@leyyo/core';
import { ContainsRecord, recordMarking } from '@leyyo/security';

/**
 * Which record classes may contain which (`@ContainsRecord` of `@leyyo/security`), read once from the
 * registry: the classes whose records may be above or below a record of a class, at any depth. A
 * class may contain itself (a folder in a folder).
 */
export interface RecordTree {
  /** The classes that may hold a record of `cls` at some level above it; empty for a flat one. */
  ancestorsOf(cls: AnyClass): readonly AnyClass[];
  /** The classes whose records may be below a record of `cls` at some level. */
  descendantsOf(cls: AnyClass): readonly AnyClass[];
  /** Forgets what it read, so classes defined later are seen. Only for tests. */
  $testReset(): void;
}

class RecordTreeImpl implements RecordTree {
  private _children: Map<AnyClass, readonly AnyClass[]> | undefined;
  private _parents: Map<AnyClass, AnyClass[]> | undefined;

  constructor() {
    testResets.register('leyyo.security.entity.record-tree', () => {
      this.$testReset();
    });
  }

  ancestorsOf(cls: AnyClass): readonly AnyClass[] {
    const { parents } = this._build();
    return this._walk(cls, (c) => parents.get(c) ?? []);
  }

  descendantsOf(cls: AnyClass): readonly AnyClass[] {
    const { children } = this._build();
    return this._walk(cls, (c) => children.get(c) ?? []);
  }

  $testReset(): void {
    this._children = undefined;
    this._parents = undefined;
  }

  /**
   * The classes reached from `cls` by `next`, `cls` too when it reaches itself; a cycle is walked
   * once.
   */
  private _walk(cls: AnyClass, next: (c: AnyClass) => readonly AnyClass[]): AnyClass[] {
    const seen = new Set<AnyClass>();
    const queue = [...next(cls)];
    const out: AnyClass[] = [];
    for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
      if (!seen.has(c)) {
        seen.add(c);
        out.push(c);
        queue.push(...next(c));
      }
    }
    return out;
  }

  /** Reads the `@ContainsRecord` of every class once. */
  private _build(): {
    readonly children: Map<AnyClass, readonly AnyClass[]>;
    readonly parents: Map<AnyClass, AnyClass[]>;
  } {
    if (this._children !== undefined && this._parents !== undefined) {
      return { children: this._children, parents: this._parents };
    }
    const children = new Map<AnyClass, readonly AnyClass[]>();
    const parents = new Map<AnyClass, AnyClass[]>();
    for (const cls of registry.classesBy(registry.get(ContainsRecord))) {
      const contained = recordMarking.of(cls).contains;
      children.set(cls, contained);
      for (const child of contained) {
        parents.set(child, [...(parents.get(child) ?? []), cls]);
      }
    }
    this._children = children;
    this._parents = parents;
    return { children, parents };
  }
}

/** The containment of the record classes of the application. */
export const recordTree: RecordTree = new RecordTreeImpl();
