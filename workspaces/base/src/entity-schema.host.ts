import {
  Config,
  config,
  Field,
  Injectable,
  OnBootstrap,
  OnReady,
  OnVerify,
  schemaSteps,
  type HookCall,
} from '@leyyo/core';
import { entitySchema } from './entity-schema.ts';
import { repositories } from './repositories.ts';
import { RecordStoreHost } from '@leyyo/record';

/** How long the schema may take at bootstrap: 10 minutes. */
const SCHEMA_TIMEOUT_MS = 600_000;

/** Whether the entity schema is made when the application starts (`ENTITY_SCHEMA_*`). */
@Config('leyyo.entity.EntitySchemaConfig', { prefix: 'ENTITY_SCHEMA', onDemand: true })
export class EntitySchemaConfig {
  /**
   * `ENTITY_SCHEMA_ON_START`: makes the collections and indexes of the repositories at bootstrap
   * (`entitySchema.apply()`), for the entities alone; without it `SCHEMA_ON_START` of
   * `@leyyo/core` decides for every package (`schemaSteps.isOnStart`): on by default in
   * `development` and `test`, off in `staging` and `production`, where the deploy step
   * `leyyo run core.schema` makes the schema of every package (the entities are its step `entity`).
   */
  @Field('boolean | undefined')
  onStart?: boolean;
}

/**
 * Makes the repositories declared `@Injectable()` but not asked for yet, in every environment, and
 * the entity schema at bootstrap when `ENTITY_SCHEMA_ON_START` says so (by default outside
 * `staging` and `production`): after the stores opened, before the ready stage, where servers
 * start to listen. In a run of `leyyo run entity.schema` or `leyyo run core.schema` it applies the
 * task's plan here (`entitySchema.applyEarly`), so a package whose bootstrap hook reads its own
 * collection orders itself after this host (`after: [EntitySchemaHost]`, the key ring of
 * `@leyyo/protect-entity`) and finds it made on an empty schema.
 *
 * A record store attached, or a repository made, after the bootstrap hook ran (inside a bootstrap
 * hook that runs later, or a ready hook) gets its schema in a late pass, when the start makes the
 * schema: at `ready` and again at `verify`, after `RecordStoreHost` opened the late stores, each
 * pass only for what no pass before it ensured (record-39). A repository whose store is still not
 * attached at `verify` stops the start (`leyyo.record.store.not-found`). What comes while the
 * application runs gets no schema and a developer warning at its first use
 * (`leyyo.entity.schema.late.source`). Joins the application when the package is imported; never
 * call it yourself.
 */
@Injectable()
export class EntitySchemaHost {
  /** Makes the collections and indexes the repositories need, unless they exist. */
  // Its own time limit: a store makes a collection and its indexes in seconds (Couchbase takes
  // 3-4 s each), so a real schema outlasts the lifecycle's hookTimeoutMs (10 s) by far.
  @OnBootstrap({ after: [RecordStoreHost], timeoutMs: SCHEMA_TIMEOUT_MS })
  async apply(): Promise<void> {
    // The lazy `@Injectable()` repositories, in every environment: their constructors register
    // them, and the checks of the start (`EntityControllerHost`) and the routes look them up.
    repositories.makeDeclared();
    // `ENTITY_SCHEMA_ON_START` for the entities alone, else `SCHEMA_ON_START` of every step.
    if (schemaSteps.isOnStart(config.get(EntitySchemaConfig).onStart)) {
      entitySchema.beginStart();
      // A store a later hook attaches is left to the late passes.
      await entitySchema.apply({ attachedOnly: true });
    } else {
      // A schema task (a deploy step) makes the schema before other bootstrap hooks read it.
      await entitySchema.applyEarly();
    }
  }

  /**
   * Makes the collections and indexes of what was attached or made since the pass before: the
   * record stores a later bootstrap hook or a ready hook attached, and the repositories made
   * there. Runs at `ready` and, for the last time, at `verify`, where a repository without an
   * attached store stops the start. Nothing when the start makes no schema.
   * @throws {DeveloperError} `leyyo.record.store.not-found` at `verify`, and the errors of `apply`.
   */
  @OnReady({ after: [RecordStoreHost], timeoutMs: SCHEMA_TIMEOUT_MS })
  @OnVerify({ after: [RecordStoreHost], timeoutMs: SCHEMA_TIMEOUT_MS })
  async applyLate(call?: HookCall): Promise<void> {
    if (!entitySchema.isStarting) {
      return;
    }
    const isLast = call?.stage !== 'ready';
    repositories.makeDeclared();
    await entitySchema.apply({ onlyNew: true, attachedOnly: !isLast });
    if (isLast) {
      entitySchema.endStart();
    }
  }
}
