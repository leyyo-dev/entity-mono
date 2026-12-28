import { Field, setFqn } from '@leyyo/core';
import type { FilterOp } from '@leyyo/entity-types';
import { FQN } from './leyyo/namespace.ts';

/** A condition of `<plural>Filter`: a field, an operator and its values (`pag.2.5`). */
export class FilterConditionDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.entity.FilterOp')
  op!: FilterOp;
  @Field('(string | number | boolean)[] | undefined')
  values?: (string | number | boolean)[];
}
setFqn(FilterConditionDto, FQN.of('FilterConditionDto'));
