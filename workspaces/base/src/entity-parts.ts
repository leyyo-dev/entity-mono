import {
  AllowExtraProperties,
  DeveloperError,
  Field,
  fieldsOf,
  getFqn,
  refType,
  registry,
  setFqn,
  stereotypes,
  toNode,
  unionType,
  type AnyClass,
} from '@leyyo/core';
import { isDeepStrictEqual } from 'node:util';
import { FORBIDDEN_SEGMENTS } from '@leyyo/record';
import type { EntityDocument } from './decorators.ts';
import type { RefMode } from './ref-mode.ts';

/** A typed part of an entity, added by `@EntityPart`. */
export interface EntityPartSpec {
  /** The class of the part. */
  readonly cls: AnyClass;
  /** Where its value is in the record, dotted. */
  readonly path: string;
  /** The mode of its relations and enums that set none; the entity's when missing. */
  readonly mode?: RefMode;
}

/** A place on the way to a part: an object whose keys are written on their own. */
interface PartNode {
  /** The class of the objects at this place. */
  readonly cls: AnyClass;
  /** The next places on the way; `undefined` for a part itself. */
  readonly children: Map<string, PartNode | undefined>;
}

/** The parts of one entity. */
interface PartSet {
  readonly specs: EntityPartSpec[];
  /** The top-level fields the parts are in; `undefined` for a part that is a top-level field. */
  readonly roots: Map<string, PartNode | undefined>;
}

/**
 * The typed parts that packages add to entities they do not own (`@EntityPart`). A part is
 * declared as a `@Field` of the entity's class, with a generated class for every object on the way,
 * so inputs, answers, schemas and filters see it as a nested DTO; `entityMeta` puts its decorated
 * fields among those of the entity, named by their paths.
 */
export interface EntityParts {
  /**
   * Adds a part to an entity.
   * @throws {DeveloperError} `leyyo.entity.invalid-part` for a target that is no entity, a wrong
   * path or a path the entity or another part uses; `leyyo.entity.late-part` when the entity was
   * read already.
   */
  add(target: AnyClass, isEntity: boolean, spec: EntityPartSpec): void;
  /**
   * The parts of an entity and of the entities it extends, read by `entityMeta` once: a part added
   * later fails.
   * @throws {DeveloperError} `leyyo.entity.late-part` when something read the fields of the class
   * before a part was added.
   */
  read(cls: AnyClass): readonly EntityPartSpec[];
  /** The entity and the path of a part's class; `undefined` for every other class. */
  ownerOf(cls: AnyClass): { readonly target: AnyClass; readonly path: string } | undefined;
  /** Whether a top-level field of the entity holds parts. */
  isRoot(cls: AnyClass, name: string): boolean;
  /**
   * The value of a top-level field with parts, as a write gives it: without the keys it sets to
   * `null` or `undefined` (removed) and those equal to the stored ones, on the way to the parts.
   */
  given(cls: AnyClass, name: string, value: unknown, stored: unknown): PartsWrite;
  /** The stored value with a write on it: every key on the way to a part the write has not stays. */
  merged(cls: AnyClass, name: string, stored: unknown, write: PartsWrite): unknown;
  /** `after` with `null` for every key on the way to a part that `before` has and `after` has not. */
  withRemovals(cls: AnyClass, name: string, before: unknown, after: unknown): unknown;
}

/** What a write gives for a top-level field with parts. */
export interface PartsWrite {
  readonly value: unknown;
  /** The dotted paths, below the field, the write removes. */
  readonly removed: readonly string[];
}

const SEGMENT = /^[a-z][A-Za-z0-9]*$/;
const NONE: readonly EntityPartSpec[] = [];

const isObject = (value: unknown): value is EntityDocument =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Declares a field on a class after its definition, through the protocol of a TC39 decorator. */
function declare(cls: AnyClass, name: string, type: AnyClass): void {
  const metadata = (cls as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];
  const context = {
    kind: 'field',
    name,
    static: false,
    private: false,
    metadata,
    access: { has: () => false, get: () => undefined, set: () => undefined },
    addInitializer: () => undefined,
  } as unknown as ClassFieldDecoratorContext;
  Field(unionType(toNode(type), refType('undefined')))(undefined, context);
}

class EntityPartsImpl implements EntityParts {
  private readonly _sets = new WeakMap<AnyClass, PartSet>();
  private readonly _owners = new WeakMap<
    AnyClass,
    { readonly target: AnyClass; readonly path: string }
  >();
  /** The classes `read` was asked of, with the entities they extend. */
  private readonly _read = new WeakSet<AnyClass>();
  /** What `read` answered: no part is added to a class it was asked of. */
  private readonly _specs = new WeakMap<AnyClass, readonly EntityPartSpec[]>();

  add(target: AnyClass, isEntity: boolean, spec: EntityPartSpec): void {
    const entity = getFqn(target) ?? target.name;
    const { cls, path } = spec;
    const fail = (problem: string, fix: string): never => {
      throw new DeveloperError('leyyo.entity.invalid-part', `${cls.name}: ${problem}`, {
        entity,
        part: cls.name,
        path,
        hint: 'A part adds typed fields under a path of an entity; the path is made of camelCase names, and nothing else declares it.',
        fix,
      });
    };
    if (!isEntity) {
      fail(
        `${entity} is no entity`,
        `Decorate ${target.name} with @Entity(fqn), or name an entity class in of.`,
      );
    }
    const segments = path.split('.');
    if (!segments.every((s) => SEGMENT.test(s) && !FORBIDDEN_SEGMENTS.includes(s))) {
      fail(
        `${path} is no path of a part`,
        "Give camelCase names joined with dots: at: 'extensions.doorEng'.",
      );
    }
    if (this._read.has(target)) {
      throw this._late(entity, path);
    }
    let set = this._sets.get(target);
    if (set === undefined) {
      set = { specs: [], roots: new Map() };
      this._sets.set(target, set);
    }
    const [root = path] = segments;
    if (
      !set.roots.has(root) &&
      registry.decoratorsOf(target).some((e) => e.member === root && e.kind !== 'class')
    ) {
      fail(
        `${entity} declares ${root} itself`,
        `Leave the decorators of ${root} out of ${target.name} (declare its type only), or give the part another path.`,
      );
    }
    let owner = target;
    let children = set.roots;
    for (const [at, segment] of segments.entries()) {
      const isLast = at === segments.length - 1;
      const isKnown = children.has(segment);
      const node = children.get(segment);
      if (isKnown && (isLast || node === undefined)) {
        fail(
          `another part of ${entity} uses ${segments.slice(0, at + 1).join('.')}`,
          'Give each part a path of its own, none inside another.',
        );
      }
      if (isLast) {
        declare(owner, segment, cls);
        children.set(segment, undefined);
        break;
      }
      const next = node ?? this._container(entity, segments.slice(0, at + 1));
      if (!isKnown) {
        declare(owner, segment, next.cls);
        children.set(segment, next);
      }
      owner = next.cls;
      children = next.children;
    }
    set.specs.push(spec);
    this._owners.set(cls, { target, path });
  }

  read(cls: AnyClass): readonly EntityPartSpec[] {
    const known = this._specs.get(cls);
    if (known !== undefined) {
      return known;
    }
    let specs = NONE;
    for (const owner of this._chain(cls)) {
      this._read.add(owner);
      const set = this._sets.get(owner);
      if (set !== undefined) {
        this._assertDeclared(getFqn(cls) ?? cls.name, cls, set.roots, []);
        specs = [...specs, ...set.specs];
      }
    }
    this._specs.set(cls, specs);
    return specs;
  }

  ownerOf(cls: AnyClass): { readonly target: AnyClass; readonly path: string } | undefined {
    return this._owners.get(cls);
  }

  isRoot(cls: AnyClass, name: string): boolean {
    return this._chain(cls).some((c) => this._sets.get(c)?.roots.has(name) === true);
  }

  given(cls: AnyClass, name: string, value: unknown, stored: unknown): PartsWrite {
    const removed: string[] = [];
    const walk = (
      node: PartNode | undefined,
      from: unknown,
      before: unknown,
      path: readonly string[],
    ): unknown => {
      if (node === undefined || !isObject(from)) {
        return from;
      }
      const out: EntityDocument = {};
      for (const [key, inner] of Object.entries(from)) {
        const at = [...path, key];
        const old = isObject(before) ? before[key] : undefined;
        if (FORBIDDEN_SEGMENTS.includes(key)) {
          continue;
        }
        if (inner === undefined || inner === null) {
          removed.push(at.join('.'));
        } else if (!isDeepStrictEqual(inner, old)) {
          out[key] = walk(node.children.get(key), inner, old, at);
        }
      }
      return out;
    };
    return { value: walk(this._node(cls, name), value, stored, []), removed };
  }

  merged(cls: AnyClass, name: string, stored: unknown, write: PartsWrite): unknown {
    const removed = new Set(write.removed);
    const walk = (
      node: PartNode | undefined,
      before: unknown,
      after: unknown,
      path: readonly string[],
    ): unknown => {
      if (node === undefined || !isObject(after)) {
        return after;
      }
      const out: EntityDocument = isObject(before) ? { ...before } : {};
      for (const [key, inner] of Object.entries(after)) {
        out[key] = walk(node.children.get(key), out[key], inner, [...path, key]);
      }
      for (const key of Object.keys(out)) {
        if (removed.has([...path, key].join('.'))) {
          Reflect.deleteProperty(out, key);
        }
      }
      return out;
    };
    return walk(this._node(cls, name), stored, write.value, []);
  }

  withRemovals(cls: AnyClass, name: string, before: unknown, after: unknown): unknown {
    const walk = (node: PartNode | undefined, old: unknown, now: unknown): unknown => {
      if (node === undefined || !isObject(old) || !isObject(now)) {
        return now;
      }
      const out: EntityDocument = { ...now };
      for (const [key, inner] of Object.entries(old)) {
        out[key] = Object.hasOwn(now, key) ? walk(node.children.get(key), inner, now[key]) : null;
      }
      return out;
    };
    return walk(this._node(cls, name), before, after);
  }

  private _node(cls: AnyClass, name: string): PartNode | undefined {
    for (const owner of this._chain(cls)) {
      const node = this._sets.get(owner)?.roots.get(name);
      if (node !== undefined) {
        return node;
      }
    }
    return undefined;
  }

  /** The class and the classes it extends. */
  private _chain(cls: AnyClass): AnyClass[] {
    const out: AnyClass[] = [];
    for (
      let owner: unknown = cls;
      typeof owner === 'function' && owner !== Function.prototype;
      owner = Object.getPrototypeOf(owner)
    ) {
      out.push(owner as AnyClass);
    }
    return out;
  }

  /** A class for the objects at a place on the way to a part; keys of no part are kept. */
  private _container(entity: string, segments: readonly string[]): PartNode {
    @AllowExtraProperties()
    class PartContainer {}
    const name = segments.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
    Object.defineProperty(PartContainer, 'name', { value: name });
    setFqn(PartContainer, `${entity}${name}`);
    stereotypes.$leyyo.mark(PartContainer, 'dto');
    return { cls: PartContainer, children: new Map() };
  }

  /** Fails when the fields of a class on the way were read before a part was declared there. */
  private _assertDeclared(
    entity: string,
    cls: AnyClass,
    children: ReadonlyMap<string, PartNode | undefined>,
    path: readonly string[],
  ): void {
    const names = new Set(fieldsOf(cls).map((f) => f.name));
    for (const [segment, node] of children) {
      if (!names.has(segment)) {
        throw this._late(entity, [...path, segment].join('.'));
      }
      if (node !== undefined) {
        this._assertDeclared(entity, node.cls, node.children, [...path, segment]);
      }
    }
  }

  private _late(entity: string, path: string): DeveloperError {
    return new DeveloperError(
      'leyyo.entity.late-part',
      `The part at ${path} was added to ${entity} after its fields were read`,
      {
        entity,
        path,
        hint: 'An EntityApi, a controller, a resolver, a mapped DTO or the first use of a repository reads the fields of an entity once and keeps them; a part added later would be missing there.',
        fix: `Import the module of the part before the modules that use ${entity} (its EntityApi, controllers and resolvers), and keep the entity class in a module of its own.`,
      },
    );
  }
}

/** The parts packages add to entities. */
export const entityParts: EntityParts = new EntityPartsImpl();
