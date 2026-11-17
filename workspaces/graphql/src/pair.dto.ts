import { Field, setFqn } from '@leyyo/core';

/** A pair as GraphQL sends it: the id and the display keys of the entity's pair. */
export class PairDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer') id!: string | number;
  @Field('leyyo.core.PlainText') name!: string;
  @Field('leyyo.core.PlainText | undefined') icon?: string;
  @Field('leyyo.core.PlainText | undefined') color?: string;
  @Field('leyyo.core.PlainText | undefined') bgColor?: string;
  @Field('leyyo.core.PlainText | undefined') url?: string;
}
setFqn(PairDto, 'leyyo.entity.graphql.PairDto');
