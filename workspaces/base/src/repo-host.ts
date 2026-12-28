import { Injectable, logger, OnBootstrap } from '@leyyo/core';
import { RecordStoreHost } from '@leyyo/record';
import { entityFiles } from './file-relations.ts';
import { encryptedFields } from './encrypted-fields.ts';
import { repositories } from './repositories.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('EntityRepoHost'));

/**
 * Checks the repositories at bootstrap, before the record stores open (`RecordStoreHost` of
 * `@leyyo/record`): a repository of an entity with `@Encrypted` fields needs data protection set
 * up by then, and one with `@FileRelation` fields the file hooks they name. Joins the application
 * when the package is imported; never call it yourself.
 */
@Injectable()
export class EntityRepoHost {
  /**
   * Checks every repository made so far.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-protection`,
   * `leyyo.entity.file-hook-missing`.
   */
  @OnBootstrap({ before: [RecordStoreHost] })
  check(): void {
    for (const repo of repositories.list()) {
      encryptedFields.assertProtection(repo.definition);
      const fields = encryptedFields.clearAcceptedOf(repo.definition);
      if (fields.length > 0) {
        log.warn('encrypted fields accept clear values (acceptsClear)', {
          entity: repo.definition.fqn,
          fields,
          fix: 'Remove acceptsClear from @Encrypted once encryptStored() went through every record.',
        });
      }
      entityFiles.assertHooks(repo.definition);
    }
  }
}
