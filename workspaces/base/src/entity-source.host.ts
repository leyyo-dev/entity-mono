import { DeveloperError, Injectable, OnVerify } from '@leyyo/core';
import { entityMeta, type EntityDefinition, type EntityField } from './meta.ts';
import { namedTargets } from './named-targets.ts';
import { polymorphicParents } from './polymorphic-parents.ts';
import { lookupSources } from './relations.ts';
import { repositories } from './repositories.ts';

/**
 * Fails the start when a relation of a repository's entity targets an entity with no source: no
 * repository in this service and no remote (`lookupSources.remote`). Its first write would fail
 * with the same error (`leyyo.entity.no-lookup-source`); the usual cause is a repository module
 * that nothing imports. Runs as a verify hook (`@OnVerify` of `@leyyo/core`): after every ready
 * hook and the loads they deferred, so a remote or a repository registered in an `@OnReady` hook
 * counts. It also fails for `onDelete: 'restrict'` on a target of another service, which would
 * hold nothing back. Joins the application when the package is imported; never call it yourself.
 */
@Injectable()
export class EntitySourceHost {
  /**
   * Checks the relation targets of every repository made so far.
   * @throws {DeveloperError} `leyyo.entity.no-lookup-source`, `leyyo.entity.restrict-not-local`.
   */
  @OnVerify()
  check(): void {
    for (const repo of repositories.list()) {
      const def = repo.definition;
      for (const field of def.fields.values()) {
        this._checkRestrict(def, field);
        const target = field.relation?.target;
        if (target === undefined) {
          continue;
        }
        const fqn = entityMeta.of(target).fqn;
        if (lookupSources.find(fqn) === undefined) {
          const named = namedTargets.fqnOf(target) === undefined ? target.name : `'${fqn}'`;
          throw new DeveloperError(
            'leyyo.entity.no-lookup-source',
            `${def.fqn}.${field.name}: the relation targets ${fqn}, which has no repository or remote (lookupSources.remote)`,
            {
              entity: def.fqn,
              field: field.name,
              target: fqn,
              hint: 'A relation reads the refs of its target from the local repository or from the remote of the service that owns it; a repository is registered when its module loads, so a module that nothing imports never registers it.',
              fix: `Import the module of the repository of ${target.name} where the application starts (src/main.ts), create one, or register the owner: lookupSources.remote(${named}, inject(${target.name}Remote)).`,
            },
          );
        }
      }
    }
  }
  /** The service that owns a remote target does not know this relation, so it would never ask. */
  private _checkRestrict(def: EntityDefinition, field: EntityField): void {
    if ((field.relation ?? field.polymorphic)?.onDelete !== 'restrict') {
      return;
    }
    const targets =
      field.relation === undefined
        ? polymorphicParents.targetsOf(field)
        : [entityMeta.of(field.relation.target).fqn];
    const remote = targets.find(
      (t) => lookupSources.find(t) !== undefined && repositories.findByFqn(t) === undefined,
    );
    if (remote !== undefined) {
      throw new DeveloperError(
        'leyyo.entity.restrict-not-local',
        `${def.fqn}.${field.name}: onDelete restrict cannot hold back a delete of ${remote}, which another service owns`,
        {
          entity: def.fqn,
          field: field.name,
          target: remote,
          hint: 'Before a delete a repository asks the repositories of its own service whether a record names it; the service that owns this target does not know this relation and would delete the record all the same.',
          fix: "Use onDelete: 'keep', 'mark' or 'cascade' (on a polymorphic parent also a closed list of local targets), and refuse the delete in the service that owns the target, e.g. in its beforeTrash and beforeRemove hooks.",
        },
      );
    }
  }
}
