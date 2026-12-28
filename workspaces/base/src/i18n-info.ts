import { defineValidator } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The one custom keyword of leyyo in JSON Schema; see `relation-info.ts`. */
const LEYYO_KEYWORD = 'x-leyyo';

/**
 * Writes an `@I18n` field into its JSON Schema: the widget `i18n` (`x-leyyo.widgets`), a box per
 * language, which the UI descriptor of `@leyyo/doc` takes. A rule that never fails and gives only
 * its schema part, like `fileInfo`.
 */
export interface I18nInfo {
  /** Puts the rule on an `@I18n` field. */
  decorate(context: ClassFieldDecoratorContext): void;
}

class I18nInfoImpl implements I18nInfo {
  private readonly _rule = defineValidator({
    fqn: FQN.of('I18nInfo'),
    message: 'Is a text per language',
    check: () => undefined,
    properties: { 'json-schema': () => ({ [LEYYO_KEYWORD]: { widgets: ['i18n'] } }) },
  });

  decorate(context: ClassFieldDecoratorContext): void {
    this._rule()(undefined, context);
  }
}

/** The rule that carries `@I18n` into JSON Schema. */
export const i18nInfo: I18nInfo = new I18nInfoImpl();
