import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * How an entity takes texts from the text server (leyyo/i18n-mono), e.g.
 * `{ "leyyo.entity.TextSettings": { "shouldTakeResourceTexts": true } }`.
 */
@Settings(FQN)
export class TextSettings {
  /**
   * Whether `EntityTextListener` writes the resources the text server changed into the `@I18n`
   * fields of this service's records (the text server is where they are translated, its `server`
   * mode). Off by default: a service that owns its texts (the `app` mode) never takes them back.
   */
  @Field('boolean')
  shouldTakeResourceTexts = false;
}
