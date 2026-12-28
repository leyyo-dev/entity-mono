import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** Whether the entity schema is made when the application starts (`ENTITY_SCHEMA_*`). */
@Config(FQN, { prefix: 'ENTITY_SCHEMA', onDemand: true })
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
