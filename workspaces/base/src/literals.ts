// The literals of the package and of @leyyo/entity-types get their FQNs here (the literal files
// hold only their lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { FilterOpItems, PairKeyItems, ReportFnItems, SearchLevelItems } from '@leyyo/entity-types';
import { CascadeActionItems } from './cascade-action.ts';
import { DerivedWhenItems } from './derived-when.ts';
import { EntityConnectionScopeItems } from './store/entity-connection-scope.ts';
import { EntityEventItems } from './entity-event.ts';
import { OnDeleteItems } from './on-delete.ts';
import { PortionModeItems } from './portion-mode.ts';
import { UnknownFieldPolicyItems } from './unknown-field-policy.ts';

defineLiteral(PortionModeItems, 'leyyo.entity.PortionMode');
defineLiteral(OnDeleteItems, 'leyyo.entity.OnDelete');
defineLiteral(DerivedWhenItems, 'leyyo.entity.DerivedWhen');
defineLiteral(UnknownFieldPolicyItems, 'leyyo.entity.UnknownFieldPolicy');
defineLiteral(CascadeActionItems, 'leyyo.entity.CascadeAction');
defineLiteral(EntityEventItems, 'leyyo.entity.EntityEvent');
defineLiteral(FilterOpItems, 'leyyo.entity.FilterOp');
defineLiteral(PairKeyItems, 'leyyo.entity.PairKey');
defineLiteral(ReportFnItems, 'leyyo.entity.ReportFn');
defineLiteral(SearchLevelItems, 'leyyo.entity.SearchLevel');
defineLiteral(EntityConnectionScopeItems, 'leyyo.entity.EntityConnectionScope');
