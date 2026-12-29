import type { AnyClass } from '@leyyo/core';
import type { EntityMeta, RefShape, RelationField } from './meta.ts';
import type { OnDelete } from './on-delete.ts';
import type { RefMode } from './ref-mode.ts';
import type { RelationKind } from '@leyyo/entity-types';
import type { RelationRole } from '@leyyo/entity-types';

/** A relation: the owner's field that stores a ref of the target. */
export interface GraphEdge {
  readonly owner: AnyClass;
  readonly field: string;
  readonly target: AnyClass;
  readonly mode: RefMode;
  readonly onDelete: OnDelete;
  readonly isMany: boolean;
  readonly isInRef: boolean;
  readonly cycleDepth: number;
  /** Derived from the options (`RelationField.kind`). */
  readonly kind: RelationKind;
  /** Ownership (`parent`) or association (`peer`), so documents draw them apart. */
  readonly role: RelationRole;
}

/**
 * A place where a source is stored: in the records of `owner`, at `path` (dotted), reached through
 * `hops` (the first is the owner's own field, the next ones run through the refs it stores).
 */
export interface GraphPath {
  readonly source: AnyClass;
  readonly owner: AnyClass;
  readonly path: string;
  readonly hops: readonly GraphEdge[];
  /** Every hop follows its source, so a change of the source reaches this path. */
  readonly isCurrent: boolean;
  /** Some hop holds many refs, so the path runs through an array. */
  readonly isMany: boolean;
  /** What the deletion of the source does here: the last hop's setting. */
  readonly onDelete: OnDelete;
}

/**
 * The relations between entities and every place each one is stored, nested refs included.
 * Built from the definitions; cycles are cut as the refs are, so it is finite.
 */
export class EntityGraph {
  /** The entities of the graph. */
  readonly nodes: readonly AnyClass[];
  /** Every relation of every entity. */
  readonly edges: readonly GraphEdge[];
  /** Every place a source is stored. */
  readonly paths: readonly GraphPath[];

  /** Builds the graph of the classes. */
  constructor(classes: readonly AnyClass[], meta: EntityMeta) {
    this.nodes = classes;
    const edges: GraphEdge[] = [];
    for (const owner of classes) {
      for (const field of meta.of(owner).fields.values()) {
        if (field.relation !== undefined) {
          edges.push(this._edge(owner, field.name, field.relation));
        }
      }
    }
    this.edges = edges;
    const paths: GraphPath[] = [];
    for (const edge of edges) {
      this._walk(edge.owner, edge.field, [edge], meta.ref(edge.target), meta, paths);
    }
    this.paths = paths;
  }

  /** The relations of an owner. */
  edgesFrom(owner: AnyClass): GraphEdge[] {
    return this.edges.filter((e) => e.owner === owner);
  }

  /** The relations to a source. */
  edgesTo(source: AnyClass): GraphEdge[] {
    return this.edges.filter((e) => e.target === source);
  }

  /** The relations to a source whose owners change with its deletion: `mark` and `cascade`. */
  deleteEdgesTo(source: AnyClass): GraphEdge[] {
    return this.edgesTo(source).filter((e) => e.onDelete === 'mark' || e.onDelete === 'cascade');
  }

  /** Every place a source is stored. */
  pathsTo(source: AnyClass): GraphPath[] {
    return this.paths.filter((p) => p.source === source);
  }

  /** The places a change of the source must reach: every hop `current`. */
  currentPathsTo(source: AnyClass): GraphPath[] {
    return this.pathsTo(source).filter((p) => p.isCurrent);
  }

  /** The id paths of an owner that need an index, e.g. `brand.id`, `brand.country.id`. */
  indexPathsOf(owner: AnyClass): string[] {
    return this.paths.filter((p) => p.owner === owner).map((p) => `${p.path}.id`);
  }

  private _edge(owner: AnyClass, field: string, relation: RelationField): GraphEdge {
    return {
      owner,
      field,
      target: relation.target,
      mode: relation.mode,
      onDelete: relation.onDelete,
      isMany: relation.isMany,
      isInRef: relation.isInRef,
      cycleDepth: relation.cycleDepth,
      kind: relation.kind,
      role: relation.role,
    };
  }

  private _walk(
    owner: AnyClass,
    path: string,
    hops: readonly GraphEdge[],
    shape: RefShape,
    meta: EntityMeta,
    out: GraphPath[],
  ): void {
    const last = hops.at(-1);
    if (last === undefined) {
      return;
    }
    out.push({
      source: last.target,
      owner,
      path,
      hops,
      isCurrent: hops.every((h) => h.mode === 'current'),
      isMany: hops.some((h) => h.isMany),
      onDelete: last.onDelete,
    });
    for (const [name, node] of Object.entries(shape)) {
      if (node.kind !== 'relation' || node.target === undefined) {
        continue;
      }
      const relation = meta.of(last.target).fields.get(name)?.relation;
      if (relation !== undefined) {
        const edge = this._edge(last.target, name, relation);
        this._walk(owner, `${path}.${name}`, [...hops, edge], node.shape, meta, out);
      }
    }
  }
}
