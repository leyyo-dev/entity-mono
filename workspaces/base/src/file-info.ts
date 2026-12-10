import { defineValidator, getFqn, type AnyClass } from '@leyyo/core';

/** The one custom keyword of leyyo in JSON Schema; see `relation-info.ts`. */
const LEYYO_KEYWORD = 'x-leyyo';

/** What a file relation tells its schema. */
interface FileInfoOptions {
  readonly isMany: boolean;
  readonly isWrapped: boolean;
  /** The DTO of the values of the file's use in the record (`custom`), when given. */
  readonly custom?: () => AnyClass;
}

/**
 * Writes a file relation into the JSON Schema of its field (doc-209): the widgets `file` or
 * `multi-file` (`x-leyyo.widgets`) and `x-leyyo.file: { isMany?, isWrapped?, custom? }`, the FQN of
 * the DTO of its `custom` values, which the UI descriptor of `@leyyo/doc` gives as `fileFields`.
 * A rule that never fails and gives only its schema part, like `relationInfo`.
 */
export interface FileInfo {
  /** Puts the rule on a file relation field. */
  decorate(
    context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext,
    options: FileInfoOptions,
  ): void;
}

class FileInfoImpl implements FileInfo {
  private readonly _rule = defineValidator<FileInfoOptions>({
    fqn: 'leyyo.entity.FileInfo',
    message: 'Is a file relation',
    check: () => undefined,
    properties: {
      'json-schema': (options) => {
        const custom = options.custom === undefined ? undefined : getFqn(options.custom());
        return {
          [LEYYO_KEYWORD]: {
            widgets: [options.isMany ? 'multi-file' : 'file'],
            file: {
              ...(options.isMany ? { isMany: true } : {}),
              ...(options.isWrapped ? { isWrapped: true } : {}),
              ...(custom === undefined ? {} : { custom }),
            },
          },
        };
      },
    },
  });

  decorate(
    context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext,
    options: FileInfoOptions,
  ): void {
    this._rule(options)(undefined, context);
  }
}

/** The rule that carries a file relation into JSON Schema. */
export const fileInfo: FileInfo = new FileInfoImpl();
