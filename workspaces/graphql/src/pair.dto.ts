import { Field, setFqn } from '@leyyo/core';

/** A pair as GraphQL sends it: the id and the display keys of the entity's pair. */
export class PairDto {
  @Field('text | integer') id!: string | number;
  @Field('text') name!: string;
  @Field('text | undefined') icon?: string;
  @Field('text | undefined') color?: string;
  @Field('text | undefined') bgColor?: string;
  @Field('text | undefined') url?: string;
}
setFqn(PairDto, 'leyyo.entity.graphql.PairDto');
