import { CommonConfig, Config, config, Field, Injectable, OnBootstrap, tasks } from '@leyyo/core';
import { entitySchema } from './entity-schema.ts';
import { EntityStoreHost } from './store/host.ts';

/** How long the schema may take at bootstrap: 10 minutes. */
const SCHEMA_TIMEOUT_MS = 600_000;

/** Whether the entity schema is made when the application starts (`ENTITY_SCHEMA_*`). */
@Config('leyyo.entity.EntitySchemaConfig', { prefix: 'ENTITY_SCHEMA', onDemand: true })
export class EntitySchemaConfig {
  /**
   * `ENTITY_SCHEMA_ON_START`: makes the collections and indexes of the repositories at bootstrap
   * (`entitySchema.apply()`), so a developer never runs `leyyo run entity.schema` by hand. On by
   * default in `development` and `test`, off in `staging` and `production` (`DEPLOY_ENV`): there a
   * deploy step makes them (a Job or an init container running `leyyo run entity.schema`), since
   * pods would race to build them, a large index would hold the start, and the application's
   * database user should not change the schema.
   */
  @Field('boolean | undefined') onStart?: boolean;
}

/**
 * Makes the entity schema at bootstrap when `ENTITY_SCHEMA_ON_START` says so (by default outside
 * `staging` and `production`): after the stores opened, before the ready stage, where servers
 * start to listen. A run of `leyyo run` skips it. Joins the application when the package is
 * imported; never call it yourself.
 */
@Injectable()
export class EntitySchemaHost {
  /** Makes the collections and indexes the repositories need, unless they exist. */
  // Its own time limit: a store makes a collection and its indexes in seconds (Couchbase takes
  // 3-4 s each), so a real schema outlasts the lifecycle's hookTimeoutMs (10 s) by far.
  @OnBootstrap({ after: [EntityStoreHost], timeoutMs: SCHEMA_TIMEOUT_MS })
  async apply(): Promise<void> {
    if (tasks.isTask) {
      return;
    }
    const given = config.get(EntitySchemaConfig).onStart;
    const environment = config.get(CommonConfig).deployEnv;
    if (given ?? (environment === 'development' || environment === 'test')) {
      await entitySchema.apply();
    }
  }
}
