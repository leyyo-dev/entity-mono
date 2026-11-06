import { Field, setFqn } from '@leyyo/core';

/** A sort key of `<plural>Filter`: a field and `asc` or `desc`. */
export class FilterOrderDto {
  @Field('text') name!: string;
  @Field("'asc' | 'desc'") direction!: 'asc' | 'desc';
}
setFqn(FilterOrderDto, 'leyyo.entity.graphql.FilterOrderDto');
