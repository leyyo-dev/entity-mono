import { DeveloperError } from '@leyyo/core';
import type { SysUser } from '@leyyo/entity-types';
import type { EntityDocument } from './decorators.ts';

/** Options of `sysUserUpgrade`. */
export interface SysUserUpgradeOptions {
  /**
   * The moment (ISO 8601, UTC) from which this application wrote tuples in the order
   * `[client, user?, actor?]` (its first deploy of the tuple of that order, 2026-11-08): a tuple written
   * before it (`createdBy` before `createdAt` reached it, `updatedBy` before `updatedAt`) is of the
   * older order `[user, client?, actor?]`. Leave it out when the application never wrote the older
   * order.
   * @see ISO 8601
   */
  readonly userFirstBefore?: string;
}

/** The parts of a stored tuple as an object, empty parts and an actor equal to the user left out. */
function named(tuple: readonly unknown[], isUserFirst: boolean): SysUser {
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value : undefined;
  const [first, second, third] = tuple;
  const user = text(isUserFirst ? first : second);
  const client = text(isUserFirst ? second : first);
  const given = text(third);
  const actor = given === user ? undefined : given;
  return {
    ...(user === undefined ? {} : { user }),
    ...(client === undefined ? {} : { client }),
    ...(actor === undefined ? {} : { actor }),
  };
}

/**
 * The schema upgrade step (section 10 of the design) that turns the tuples of `createdBy` and
 * `updatedBy`, written before `@leyyo/entity` 2.0.28, into the named object of `SysUser`:
 * `[null, "u1"]` becomes `{ user: "u1" }`, `["billing-service"]` becomes
 * `{ client: "billing-service" }`, `[null]` becomes `{}`. An entity enables it by raising its schema
 * version with this step:
 *
 * ```ts
 * @Entity(FQN.of('Product'), { schema: 2, upgrades: { 2: sysUserUpgrade() } })
 * ```
 *
 * A value that is already an object is left as it is, so records written after the deploy and
 * before the schema was raised are safe. The order of a tuple is told by its time, never by its
 * values (`["billing-service"]` is a client in one order and a user in the other): see
 * `userFirstBefore`. The kind and the source of the call were not stored in tuples and stay empty.
 * @throws {DeveloperError} `leyyo.entity.invalid-upgrade-time` for a `userFirstBefore` that is not
 * a time.
 * @see ISO 8601
 */
export function sysUserUpgrade(options: SysUserUpgradeOptions = {}): (doc: EntityDocument) => void {
  const { userFirstBefore } = options;
  if (userFirstBefore !== undefined && Number.isNaN(Date.parse(userFirstBefore))) {
    throw new DeveloperError(
      'leyyo.entity.invalid-upgrade-time',
      'userFirstBefore is an ISO 8601 time, e.g. 2026-11-08T12:00:00.000Z',
      {
        userFirstBefore,
        hint: 'userFirstBefore marks tuples of the older order [user, client?, actor?]; it is compared with createdAt / updatedAt.',
        fix: "Pass an ISO 8601 time in UTC: sysUserUpgrade({ userFirstBefore: '2026-11-08T12:00:00.000Z' }).",
      },
    );
  }
  const limit = userFirstBefore === undefined ? undefined : new Date(userFirstBefore).toISOString();
  const isUserFirst = (at: unknown): boolean =>
    limit !== undefined && typeof at === 'string' && at < limit;
  return (doc) => {
    for (const [by, at] of [
      ['createdBy', 'createdAt'],
      ['updatedBy', 'updatedAt'],
    ] as const) {
      const tuple = doc[by];
      if (Array.isArray(tuple)) {
        doc[by] = named(tuple, isUserFirst(doc[at]));
      }
    }
  };
}
