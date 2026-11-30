import { Injectable, OnReady, systemInfo } from '@leyyo/core';
import { entityMeta } from './meta.ts';
import { repositories } from './repositories.ts';
import { entities, type EntityModelInfo } from './search.ts';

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
    if (repositories.list().length === 0) {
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
    return {
      entity: def.fqn,
      isolation: def.isolation,
      lookup,
      ref: Object.keys(entityMeta.ref(cls)),
      search: def.search,
      filterable: fields.filter((f) => f.flags.isFilterable).map((f) => f.name),
      sortable: fields.filter((f) => f.flags.isSortable).map((f) => f.name),
    };
  }
}
