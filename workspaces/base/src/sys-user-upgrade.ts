import { DeveloperError } from '@leyyo/core';
import type { EntityDocument } from './decorators.ts';

/** Options of `sysUserUpgrade`. */
export interface SysUserUpgradeOptions {
  /**
   * The moment (ISO 8601, UTC) from which this application wrote the new order (the first deploy
   * on `@leyyo/entity` 4.1.54 or later); only `createdBy` written before `createdAt` reached it,
   * and `updatedBy` before `updatedAt`, are turned. Leave it out when the schema version is raised
   * in that same deploy: then every record of an older schema holds the old order.
   * @see ISO 8601
   */
  readonly before?: string;
}

/** A tuple of the old order `[user, client?, actor?]` in the new order `[client, user?, actor?]`. */
function turned(old: readonly unknown[]): unknown[] {
  if (old.length === 0) {
    return [...old];
  }
  const [user, client, actor] = old as readonly (string | null | undefined)[];
  const out: (string | null)[] = [client ?? null, user ?? null];
  if (actor !== undefined && actor !== null && actor !== user) {
    out.push(actor);
  }
  // Trailing empty slots are left out; `[null]` alone means nothing was known.
  while (out.length > 1 && out.at(-1) === null) {
    out.pop();
  }
  return out;
}

/**
 * The schema upgrade step (section 10 of the design) that turns `createdBy` and `updatedBy` of
 * records written before `@leyyo/entity` 4.1.54 from the old order `[user, client?, actor?]` into
 * `[client, user?, actor?]`: `["u1"]` becomes `[null, "u1"]`, `[null]` stays. An entity enables it
 * by raising its schema version with this step:
 *
 * ```ts
 * @Entity(FQN.of('Product'), { schema: 2, upgrades: { 2: sysUserUpgrade() } })
 * ```
 *
 * An old tuple is recognised by the record's schema version (the step runs only on records older
 * than its version), never by its values: `["billing-service"]` is a client in the new order and a
 * user in the old one. Records an application wrote with 4.1.54 or later before it raised the
 * schema are of the old version too; `before` keeps them as they are.
 * @throws {DeveloperError} `leyyo.entity.invalid-upgrade-time` for a `before` that is not a time.
 * @see ISO 8601
 */
export function sysUserUpgrade(options: SysUserUpgradeOptions = {}): (doc: EntityDocument) => void {
  const { before } = options;
  if (before !== undefined && Number.isNaN(Date.parse(before))) {
    throw new DeveloperError(
      'leyyo.entity.invalid-upgrade-time',
      'before is an ISO 8601 time, e.g. 2026-11-08T12:00:00.000Z',
      {
        before,
        hint: 'before keeps records written after this time as they are; it is compared with createdAt / updatedAt.',
        fix: "Pass an ISO 8601 time in UTC: sysUserUpgrade({ before: '2026-11-08T12:00:00.000Z' }).",
      },
    );
  }
  const limit = before === undefined ? undefined : new Date(before).toISOString();
  const isOld = (at: unknown): boolean =>
    limit === undefined || (typeof at === 'string' && at < limit);
  return (doc) => {
    for (const [by, at] of [
      ['createdBy', 'createdAt'],
      ['updatedBy', 'updatedAt'],
    ] as const) {
      const tuple = doc[by];
      if (Array.isArray(tuple) && isOld(doc[at])) {
        doc[by] = turned(tuple);
      }
    }
  };
}
