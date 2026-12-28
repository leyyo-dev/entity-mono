import { Field, setFqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** A sort key of `<plural>Filter`: a field and `asc` or `desc`. */
export class FilterOrderDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field("'asc' | 'desc'")
  direction!: 'asc' | 'desc';
}
setFqn(FilterOrderDto, FQN.of('FilterOrderDto'));
