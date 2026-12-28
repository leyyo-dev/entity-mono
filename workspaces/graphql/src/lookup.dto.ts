import { Field, setFqn } from '@leyyo/core';
import { GraphqlInterface, GraphqlValueType } from '@leyyo/graphql';
import { FQN } from './leyyo/namespace.ts';

/**
 * A lookup as GraphQL sends it, `interface Lookup`: the id and the name every lookup has
 * (`BaseLookup` of `@leyyo/entity-types`). Each entity and each enum list has its own type that
 * implements it, `BrandLookup` (`lookupTypes.of(Brand)`), so a front end renders any lookup with
 * one fragment (`... on Lookup { id name }`) and its codegen still sees the entity's type. A value
 * type: several services serve the same lookup type (the brand service's `brandLookup`, the bike
 * service's `bike.brand`), so with federation each subgraph prints it `@shareable`.
 */
@GraphqlValueType()
@GraphqlInterface()
export class LookupDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer')
  id!: string | number;
  @Field('leyyo.core.PlainText')
  name!: string;
}
setFqn(LookupDto, FQN.of('LookupDto'));
