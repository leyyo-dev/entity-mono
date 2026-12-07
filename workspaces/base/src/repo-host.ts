import { Injectable, OnBootstrap } from '@leyyo/core';
import { RecordStoreHost } from '@leyyo/record';
import { entityFiles } from './file-relations.ts';
import { encryptedFields } from './encrypted-fields.ts';
import { repositories } from './repositories.ts';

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
      entityFiles.assertHooks(repo.definition);
    }
  }
}
