import {
  builtin,
  DeveloperError,
  fieldsOf,
  getFqn,
  logger,
  registry,
  settings,
  testResets,
  type AnyClass,
  type UniversalDecorator,
} from '@leyyo/core';
import type { FilterOrder } from '@leyyo/entity-types';
import { EntityViewSettings } from './entity-view.settings.ts';
import { repositories } from './repositories.ts';
import { FQN } from './leyyo/namespace.ts';

/** A view of an entity: the fields a list reads and the order it takes when the call gives none. */
export interface EntityViewSpec {
  /** The fields a list reads, as `fields` of a list call takes them (dotted for nested ones). */
  readonly fields: readonly string[];
  /** The order of the list when the call gives none. */
  readonly orderBy?: readonly FilterOrder[];
}

/** The options a `@EntityView` keeps. */
interface EntityViewEntry {
  readonly name: string;
  readonly spec: EntityViewSpec;
}

/** A view's name: a token of `Prefer: view=<name>`, lower-case kebab-case. */
const VIEW_NAME = /^[a-z][a-z0-9-]{0,63}$/;
/** The fields every record has, written by the repository (`@Entity` declares them). */
const SYSTEM_FIELDS = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', '_revision'];

const log = logger.named(FQN.of('EntityViews'));

const viewDef = builtin(FQN.of('EntityView'), () =>
  registry.define<EntityViewEntry, 'class'>({
    fqn: FQN.of('EntityView'),
    targets: ['class'],
    category: 'entity',
    inherit: 'none',
    repeat: 'multiple',
    validate: (o) => {
      if (!VIEW_NAME.test(o.name)) {
        throw new DeveloperError(
          'leyyo.entity.view.invalid-name',
          `A view's name is lower-case kebab-case, not ${o.name}`,
          {
            name: o.name,
            hint: 'The name is what a client sends in `Prefer: view=<name>`, a token of the header.',
            fix: "Name it like @EntityView('card', ...) or @EntityView('list-short', ...).",
          },
        );
      }
      if (o.spec.fields.length === 0) {
        throw new DeveloperError(
          'leyyo.entity.view.no-fields',
          `The view ${o.name} reads no field`,
          {
            name: o.name,
            hint: 'A view is the fields a list reads; one without fields would read only the id.',
            fix: `Give its fields: @EntityView('${o.name}', { fields: ['name', 'status'] }).`,
          },
        );
      }
    },
  }),
);

/**
 * A view of the entity's list (entity-765): the fields a list reads and its order when the call
 * gives none, chosen by the client with `Prefer: view=<name>` on the list and filter routes of
 * `@leyyo/entity-http`. Repeat it for more views. The fields are checked when the class is
 * defined (each a field of the entity); `EntityViewSettings` and the hub may override a view or
 * add one at run time, the later layer winning (the class, the settings, the hub).
 *
 * ```ts
 * @EntityView('card', { fields: ['number', 'status', 'total'], orderBy: [{ name: 'createdAt', direction: 'desc' }] })
 * @Entity(FQN)
 * class Order { ... }
 * ```
 * @throws {DeveloperError} `leyyo.entity.view.invalid-name`, `no-fields`, `repeated`,
 * `unknown-field`.
 */
export const EntityView = viewDef.factory(
  (name: string, spec: EntityViewSpec): UniversalDecorator<'class'> =>
    (value, context) => {
      viewDef.decorate({ name, spec })(value, context);
      context.addInitializer(function (this: unknown) {
        entityViewsImpl.checkClass(this as AnyClass);
      });
    },
);

/** The views of the entities, by layer: the classes', the settings', the hub's. */
export interface EntityViews {
  /** The view `name` of the entity (by FQN), the later layer winning; `undefined` without one. */
  find(entity: string, name: string): EntityViewSpec | undefined;
  /** Every view of the entity by name, the later layer winning. */
  of(entity: string): ReadonlyMap<string, EntityViewSpec>;
  /** The views of `@EntityView` by entity FQN, as the hub declares them upward. */
  declared(): Readonly<Record<string, Readonly<Record<string, EntityViewSpec>>>>;
  /**
   * Applies a change sent down by the hub (`entity.views-changed`): `{ entity, views }`, a `null`
   * view dropping the hub's own; a view the entity cannot list is skipped with a warning.
   */
  applyChange(data: unknown): void;
  /** Applies the hub's whole state at start (`entity.views`): `{ views: { [entity]: { ... } } }`. */
  applyAll(answer: unknown): void;
  /** Drops the hub's views and the settings read. Only for tests. */
  $testReset(): void;
}

type Layer = Map<string, Map<string, EntityViewSpec>>;

class EntityViewsImpl implements EntityViews {
  private _hub: Layer = new Map();
  private _settingsSeen: unknown;
  private _settings: Layer = new Map();

  find(entity: string, name: string): EntityViewSpec | undefined {
    return (
      this._hub.get(entity)?.get(name) ??
      this._settingsLayer().get(entity)?.get(name) ??
      this._codeOf(entity).get(name)
    );
  }

  of(entity: string): ReadonlyMap<string, EntityViewSpec> {
    return new Map([
      ...this._codeOf(entity),
      ...(this._settingsLayer().get(entity) ?? []),
      ...(this._hub.get(entity) ?? []),
    ]);
  }

  declared(): Readonly<Record<string, Readonly<Record<string, EntityViewSpec>>>> {
    const out: Record<string, Record<string, EntityViewSpec>> = {};
    for (const cls of registry.classesBy(viewDef)) {
      const fqn = getFqn(cls);
      if (fqn !== undefined) {
        out[fqn] = Object.fromEntries(this._entriesOf(cls).map((e) => [e.name, e.spec]));
      }
    }
    return out;
  }

  applyChange(data: unknown): void {
    if (!isRecord(data) || typeof data['entity'] !== 'string' || !isRecord(data['views'])) {
      log.warn('a change of the views with a wrong shape is skipped');
      return;
    }
    const entity = data['entity'];
    const own = new Map(this._hub.get(entity));
    for (const [name, raw] of Object.entries(data['views'])) {
      if (raw === null) {
        own.delete(name);
        continue;
      }
      const spec = this._valid(entity, name, raw, 'hub');
      if (spec !== undefined) {
        own.set(name, spec);
      }
    }
    this._hub.set(entity, own);
  }

  applyAll(answer: unknown): void {
    if (!isRecord(answer) || !isRecord(answer['views'])) {
      log.warn('the views of the hub have a wrong shape; the last ones stay');
      return;
    }
    this._hub = this._layerOf(answer['views'], this._hub, 'hub');
  }

  $testReset(): void {
    this._hub = new Map();
    this._settings = new Map();
    this._settingsSeen = undefined;
  }

  /** Checks the fields of the views of a class as it is defined; repeated names too. */
  checkClass(cls: AnyClass): void {
    const known = new Set([...SYSTEM_FIELDS, ...fieldsOf(cls).map((f) => f.name)]);
    const seen = new Set<string>();
    for (const { name, spec } of this._entriesOf(cls)) {
      if (seen.has(name)) {
        throw new DeveloperError(
          'leyyo.entity.view.repeated',
          `${cls.name} has two views named ${name}`,
          {
            cls: cls.name,
            name,
            hint: 'A client picks a view by its name, so a name is one view.',
            fix: `Rename one of the @EntityView('${name}', ...) of ${cls.name}.`,
          },
        );
      }
      seen.add(name);
      const unknown = [...spec.fields, ...(spec.orderBy ?? []).map((o) => o.name)].filter(
        (path) => !known.has(path.replaceAll('[]', '').split('.')[0] ?? path),
      );
      if (unknown.length > 0) {
        throw new DeveloperError(
          'leyyo.entity.view.unknown-field',
          `The view ${name} of ${cls.name} names fields it does not have: ${unknown.join(', ')}`,
          {
            cls: cls.name,
            name,
            fields: unknown,
            hint: 'A view reads fields of its entity; a missing one would fail every list that asks for the view.',
            fix: `Name fields of ${cls.name} in @EntityView('${name}', ...), or add the fields.`,
          },
        );
      }
    }
  }

  /** The views of `@EntityView` of the entity by name. */
  private _codeOf(entity: string): Map<string, EntityViewSpec> {
    const cls = repositories.findByFqn(entity)?.cls ?? this._classOf(entity);
    return new Map(cls === undefined ? [] : this._entriesOf(cls).map((e) => [e.name, e.spec]));
  }

  private _classOf(entity: string): AnyClass | undefined {
    return registry.classesBy(viewDef).find((c) => getFqn(c) === entity);
  }

  private _entriesOf(cls: AnyClass): EntityViewEntry[] {
    return registry
      .decoratorsOf(cls, { def: viewDef })
      .map((e) => e.options as EntityViewEntry)
      .reverse();
  }

  /** The views of the settings, read again only when they changed. */
  private _settingsLayer(): Layer {
    const views = settings.get(EntityViewSettings).views;
    if (views !== this._settingsSeen) {
      this._settingsSeen = views;
      this._settings = isRecord(views)
        ? this._layerOf(views, this._settings, 'settings')
        : new Map<string, Map<string, EntityViewSpec>>();
      if (!isRecord(views)) {
        log.warn('the views of the settings are no object; none is used');
      }
    }
    return this._settings;
  }

  /** A layer from `{ [entity]: { [name]: spec } }`; a wrong view keeps its last good one. */
  private _layerOf(
    views: Readonly<Record<string, unknown>>,
    last: Layer,
    from: 'settings' | 'hub',
  ): Layer {
    const layer: Layer = new Map();
    for (const [entity, named] of Object.entries(views)) {
      if (!isRecord(named)) {
        log.warn('the views of an entity are no object; they are skipped', { entity, from });
        continue;
      }
      const own = new Map<string, EntityViewSpec>();
      for (const [name, raw] of Object.entries(named)) {
        const spec = this._valid(entity, name, raw, from) ?? last.get(entity)?.get(name);
        if (spec !== undefined) {
          own.set(name, spec);
        }
      }
      layer.set(entity, own);
    }
    return layer;
  }

  /** The view when it is one the entity can list; `undefined` with a warning otherwise. */
  private _valid(
    entity: string,
    name: string,
    raw: unknown,
    from: 'settings' | 'hub',
  ): EntityViewSpec | undefined {
    const spec = specOf(raw);
    const problems =
      spec === undefined || !VIEW_NAME.test(name)
        ? ['shape']
        : (repositories.findByFqn(entity)?.checkView(spec) ?? []);
    if (spec === undefined || problems.length > 0) {
      log.warn('a view is skipped; the last good one of its name stays', {
        entity,
        name,
        from,
        problems,
      });
      return undefined;
    }
    return spec;
  }
}

/** The spec when `raw` has the shape of one. */
function specOf(raw: unknown): EntityViewSpec | undefined {
  if (!isRecord(raw) || !Array.isArray(raw['fields'])) {
    return undefined;
  }
  const fields: unknown[] = raw['fields'];
  const orderBy = raw['orderBy'];
  const isOrder = (o: unknown): o is FilterOrder =>
    isRecord(o) &&
    typeof o['name'] === 'string' &&
    (o['direction'] === 'asc' || o['direction'] === 'desc');
  if (
    fields.length === 0 ||
    !fields.every((f) => typeof f === 'string') ||
    (orderBy !== undefined && (!Array.isArray(orderBy) || !orderBy.every(isOrder)))
  ) {
    return undefined;
  }
  return {
    fields: fields,
    ...(orderBy === undefined
      ? {}
      : {
          orderBy: orderBy.map((o) => ({
            name: o.name,
            direction: o.direction,
          })),
        }),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const entityViewsImpl = new EntityViewsImpl();
testResets.register('leyyo.entity.views', () => {
  entityViewsImpl.$testReset();
});

/** The views of the entities: `entityViews.find('sales.Order', 'card')`. */
export const entityViews: EntityViews = entityViewsImpl;
