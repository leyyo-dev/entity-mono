import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The limits of the record ACLs (`SECURITY_RECORD_ACL_*`): the parents of a caller and the moves. */
@Config(FQN, { prefix: 'SECURITY_RECORD_ACL', onDemand: true })
export class RecordAclConfig {
  /**
   * `SECURITY_RECORD_ACL_PARENTS_MAX`: the most parent records a caller's record rules list per
   * action and class; more allowing parents are cut (a warning), more denying ones read no record
   * (a warning).
   */
  @Field('leyyo.core.Integer')
  parentsMax = 1_000;
  /**
   * `SECURITY_RECORD_ACL_PARENTS_TTL_MS`: how long a caller's parents are kept in the process
   * without `recordParents.broadcast`; short, since another pod keeps an old ACL that long.
   */
  @Field('leyyo.core.Integer')
  parentsTtlMs = 30_000;
  /**
   * `SECURITY_RECORD_ACL_PARENTS_BROADCAST_TTL_MS`: how long they are kept with the broadcast,
   * which clears them on every pod at an ACL write; an answer without parents at most 5 min.
   */
  @Field('leyyo.core.Integer')
  parentsBroadcastTtlMs = 600_000;
  /** `SECURITY_RECORD_ACL_PARENTS_CACHE_MAX`: the most callers' parent lists a process keeps. */
  @Field('leyyo.core.Integer')
  parentsCacheMax = 10_000;
  /**
   * `SECURITY_RECORD_ACL_MOVE_SYNC_MAX`: the most records below a moved record rewritten in the
   * call; a larger subtree is finished in the background and by `recordAcls.resume`.
   */
  @Field('leyyo.core.Integer')
  moveSyncMax = 1_000;
}
