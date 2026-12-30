import {
  catalog,
  defineMethodInterceptor,
  DeveloperError,
  lifecycleExtensions,
  registry,
  type AnyClass,
  type UniversalDecorator,
} from '@leyyo/core';
import { defs } from './decorators.ts';
import { entityReads } from './entity-reads.ts';
import { FQN } from './leyyo/namespace.ts';

/** `@Audited` of `@leyyo/security-audit`, known by its name: this package does not depend on it. */
const AUDITED = 'leyyo.security.Audited';

interface IgnoreAuditOptions {
  /** Why nobody needs to know who read it: the developer's reason, for a review. */
  readonly reason: string;
}

function checkReason({ reason }: IgnoreAuditOptions): void {
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new DeveloperError(
      'leyyo.entity.ignore-audit-without-reason',
      '@IgnoreAudit needs the reason why the reads are not kept',
      {
        hint: 'Whoever reviews the audit trail must find why these reads are missing from it.',
        fix: "Say it in the mark: @IgnoreAudit('the list of countries is public').",
      },
    );
  }
}

const entityMark = registry.define<IgnoreAuditOptions, 'class'>({
  fqn: FQN.of('IgnoreAudit'),
  targets: ['class'],
  category: 'entity',
  inherit: 'none',
  validate: checkReason,
});

const methodMark = defineMethodInterceptor<IgnoreAuditOptions>({
  fqn: FQN.of('IgnoreAuditOfMethod'),
  validate: checkReason,
  around: (_call, next) => entityReads.without(next),
});

/** Whether the ordinary reads of an entity class are left out of the kept reads. */
export function ignoresAudit(cls: AnyClass): boolean {
  return registry.has(cls, entityMark);
}

/**
 * Leaves reads nobody needs to trace out of the reads a reader keeps (`entities.hook({ reads })`),
 * for the reason given.
 * On an entity its ordinary reads; `raw` and `across()` are kept, as they pass its isolation.
 * On a method every read that runs inside it, of any entity.
 * Only reads: a change is in the history, and what `@Audited` records stays recorded, so a method
 * cannot have both.
 * ```ts
 * @IgnoreAudit('the list of countries is public')
 * @Entity(FQN)
 * class Country {}
 * ```
 * @throws {DeveloperError} `leyyo.entity.ignore-audit-without-reason` as the class is defined; at
 * the start `leyyo.entity.ignore-audit-not-entity`, `leyyo.entity.ignore-audit-of-audited`.
 */
export const IgnoreAudit = entityMark.factory(
  (reason: string): UniversalDecorator<'class' | 'method'> => {
    const onEntity = entityMark.decorate({ reason });
    const onMethod = methodMark.decorate({ reason });
    return (value, context) => {
      const mark = (context.kind === 'class' ? onEntity : onMethod) as (
        value: unknown,
        context: unknown,
      ) => unknown;
      // What the decorator answers replaces the method, so it is passed on.
      return mark(value, context);
    };
  },
);

function verify(): void {
  for (const cls of registry.classesBy(entityMark)) {
    if (!registry.has(cls, defs.entity)) {
      throw new DeveloperError(
        'leyyo.entity.ignore-audit-not-entity',
        `@IgnoreAudit on ${cls.name}, which is not an @Entity, leaves nothing out`,
        {
          entity: cls.name,
          hint: 'On a class it is for the reads of an entity; on any other class it would do nothing, silently.',
          fix: `Put @IgnoreAudit('<reason>') on the methods of ${cls.name} whose reads need no trace, or on the entity they read.`,
        },
      );
    }
  }
  for (const cls of registry.classesBy(methodMark)) {
    const entries = registry.decoratorsOf(cls);
    const ignored = new Set(entries.filter((e) => e.def.root === methodMark).map((e) => e.member));
    const both = entries.find((e) => e.def.root.fqn === AUDITED && ignored.has(e.member));
    if (both !== undefined) {
      const target = `${cls.name}.${both.member ?? ''}`;
      throw new DeveloperError(
        'leyyo.entity.ignore-audit-of-audited',
        `${target} has both @Audited and @IgnoreAudit`,
        {
          target,
          hint: 'One says that every call must be known, the other that nobody needs to know what it read; a change, an export or a secret shown is never left out.',
          fix: 'Remove one of them: @IgnoreAudit is only for ordinary reads.',
        },
      );
    }
  }
}

// At start, and for the classes of a unit loaded later.
lifecycleExtensions.add({
  name: 'leyyo.entity.IgnoreAudit',
  attach: () => {
    verify();
    return catalog.onLoaded(verify);
  },
});
