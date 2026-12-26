import { Injectable, OnReady, systemInfo } from '@leyyo/core';
import { encryptedFields } from './encrypted-fields.ts';
import { entityMeta } from './meta.ts';
import { repositories } from './repositories.ts';
import { entities, type EntityModelInfo, type EntityRelationInfo } from './search.ts';

/**
 * Tells the entity hooks the models of the process once it is ready (`announced`, best-effort):
 * every entity with a repository. Joins the application when the package is imported; never call
 * it yourself.
 */
@Injectable()
export class EntityHookHost {
  /** Sends `announced` when a hook is attached. */
  @OnReady()
  announce(): void {
    // Nothing is built for a hook nobody attached.
    if (!entities.$leyyo.hasAnnounced() || repositories.list().length === 0) {
      return;
    }
    entities.$leyyo.announce({
      service: systemInfo.serviceName,
      version: systemInfo.version,
      models: repositories.list().map((r) => this._model(r.definition.cls)),
      at: new Date().toISOString(),
    });
  }

  private _model(cls: Parameters<typeof entityMeta.of>[0]): EntityModelInfo {
    const def = entityMeta.of(cls);
    const fields = [...def.fields.values()];
    const lookup: Record<string, string | null> = {};
    for (const [key, field] of Object.entries(def.lookup.fields)) {
      lookup[key] = field;
    }
    for (const key of Object.keys(def.lookup.computed)) {
      lookup[key] = null;
    }
    const history = encryptedFields.historyMarksOf(cls, def);
    const inEvent = fields.filter((f) => f.flags.isInEvent).map((f) => f.name);
    return {
      entity: def.fqn,
      isolation: def.isolation,
      lookup,
      ref: Object.keys(entityMeta.ref(cls)),
      relations: fields.flatMap((f): EntityRelationInfo[] => {
        if (f.relation !== undefined) {
          const { kind, role } = f.relation;
          return [{ field: f.name, target: entityMeta.of(f.relation.target).fqn, kind, role }];
        }
        if (f.inverse !== undefined) {
          const { kind, role } = f.inverse;
          const target = entityMeta.of(f.inverse.target).fqn;
          return [{ field: f.name, target, kind, role, inverseOf: f.inverse.field }];
        }
        return [];
      }),
      search: def.search,
      filterable: fields.filter((f) => f.flags.isFilterable).map((f) => f.name),
      sortable: fields.filter((f) => f.flags.isSortable).map((f) => f.name),
      ...(inEvent.length === 0 ? {} : { inEvent }),
      ...(Object.keys(history).length === 0 ? {} : { history }),
    };
  }
}
