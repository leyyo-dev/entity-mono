// The literals of the package and of @leyyo/entity-types get their FQNs here (the literal files
// hold only their lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import {
  FilterOpItems,
  LookupKeyItems,
  RelationKindItems,
  RelationRoleItems,
  ReportFnItems,
  SearchLevelItems,
} from '@leyyo/entity-types';
import { CascadeActionItems } from './cascade-action.ts';
import { DerivedWhenItems } from './derived-when.ts';
import { EntityEventItems } from './entity-event.ts';
import { JsonPatchOpItems } from './json-patch-op.ts';
import { OnDeleteItems } from './on-delete.ts';
import { RefModeItems } from './ref-mode.ts';
import { UnknownFieldPolicyItems } from './unknown-field-policy.ts';

defineLiteral(RefModeItems, 'leyyo.entity.RefMode');
defineLiteral(OnDeleteItems, 'leyyo.entity.OnDelete');
defineLiteral(RelationKindItems, 'leyyo.entity.RelationKind');
defineLiteral(RelationRoleItems, 'leyyo.entity.RelationRole');
defineLiteral(DerivedWhenItems, 'leyyo.entity.DerivedWhen');
defineLiteral(UnknownFieldPolicyItems, 'leyyo.entity.UnknownFieldPolicy');
defineLiteral(CascadeActionItems, 'leyyo.entity.CascadeAction');
defineLiteral(EntityEventItems, 'leyyo.entity.EntityEvent');
defineLiteral(JsonPatchOpItems, 'leyyo.entity.JsonPatchOp');
defineLiteral(FilterOpItems, 'leyyo.entity.FilterOp');
defineLiteral(LookupKeyItems, 'leyyo.entity.LookupKey');
defineLiteral(ReportFnItems, 'leyyo.entity.ReportFn');
defineLiteral(SearchLevelItems, 'leyyo.entity.SearchLevel');
