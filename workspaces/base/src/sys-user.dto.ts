import { Field, Fqn } from '@leyyo/core';
import type { SysUser } from '@leyyo/entity-types';
import { FQN } from './leyyo/namespace.ts';

/**
 * Who wrote a record, as it is stored in `createdBy` and `updatedBy` (`SysUser` of
 * `@leyyo/entity-types`): the ids of the user, the client and the actor, the kind of the call and
 * its source. A named type, so GraphQL and OpenAPI show its fields instead of free JSON; the
 * routes of `@leyyo/entity-http` send it as lookups (`SysUserView`).
 */
@Fqn(FQN)
export class SysUserDto implements SysUser {
  @Field('leyyo.core.PlainText | undefined')
  user?: string;
  @Field('leyyo.core.PlainText | undefined')
  client?: string;
  @Field('leyyo.core.PlainText | undefined')
  actor?: string;
  @Field('leyyo.core.PlainText | undefined')
  kind?: string;
  @Field('leyyo.core.PlainText | undefined')
  source?: string;
}
