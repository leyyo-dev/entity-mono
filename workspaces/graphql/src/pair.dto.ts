import { Field, setFqn } from '@leyyo/core';
import { GraphqlInterface, GraphqlValueType } from '@leyyo/graphql';

/**
 * A pair as GraphQL sends it, `interface Pair`: the id and the display keys every entity's pair
 * has (`Pair` of `@leyyo/entity-types`). Each entity has its own type that implements it,
 * `BrandPair` (`pairTypes.of(Brand)`), so a front end renders any pair with one fragment
 * (`... on Pair { id name icon color }`) and its codegen still sees the entity's type. A value
 * type: several services serve the same pair type (the brand service's `brandPair`, the bike
 * service's `bike.brand`), so with federation each subgraph prints it `@shareable`.
 */
@GraphqlValueType()
@GraphqlInterface()
export class PairDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer') id!: string | number;
  @Field('leyyo.core.PlainText') name!: string;
  @Field('leyyo.core.PlainText | undefined') icon?: string;
  @Field('leyyo.core.PlainText | undefined') color?: string;
  @Field('leyyo.core.PlainText | undefined') bgColor?: string;
  @Field('leyyo.core.PlainText | undefined') url?: string;
}
setFqn(PairDto, 'leyyo.entity.graphql.PairDto');
