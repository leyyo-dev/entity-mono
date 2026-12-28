import { Field, setFqn } from '@leyyo/core';
import { GraphqlInterface, GraphqlValueType } from '@leyyo/graphql';
import { LookupDto } from './lookup.dto.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * A lookup with the display keys, `interface DisplayLookup implements Lookup` (`DisplayLookup` of
 * `@leyyo/entity-types`): the lookup type of an entity whose lookup has a display key (an
 * `@InLookup('icon')` field, a `color` function, ...) implements it, and so does the lookup type of
 * an enum list that gives its values display fields (`defineLiteral(items, fqn, { display })`), so
 * a menu renders any of them with one fragment (`... on DisplayLookup { id name icon color }`).
 */
@GraphqlValueType()
@GraphqlInterface()
export class DisplayLookupDto extends LookupDto {
  @Field('leyyo.core.PlainText | undefined')
  icon?: string;
  @Field('leyyo.core.PlainText | undefined')
  color?: string;
  @Field('leyyo.core.PlainText | undefined')
  bgColor?: string;
  @Field('leyyo.core.PlainText | undefined')
  url?: string;
}
setFqn(DisplayLookupDto, FQN.of('DisplayLookupDto'));
