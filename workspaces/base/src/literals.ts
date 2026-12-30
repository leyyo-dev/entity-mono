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
import { EntityReadKindItems } from './entity-read-kind.ts';
import { EntityTraitItems } from './entity-trait.ts';
import { JsonPatchOpItems } from './json-patch-op.ts';
import { ErasureLeftItems } from './erasure-left.ts';
import { OnEraseItems } from './on-erase.ts';
import { OnDeleteItems } from './on-delete.ts';
import { RefModeItems } from './ref-mode.ts';
import { UnknownFieldPolicyItems } from './unknown-field-policy.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(RefModeItems, FQN.of('RefMode'));
defineLiteral(OnDeleteItems, FQN.of('OnDelete'));
defineLiteral(OnEraseItems, FQN.of('OnErase'));
defineLiteral(ErasureLeftItems, FQN.of('ErasureLeft'));
defineLiteral(RelationKindItems, FQN.of('RelationKind'));
defineLiteral(RelationRoleItems, FQN.of('RelationRole'));
defineLiteral(DerivedWhenItems, FQN.of('DerivedWhen'));
defineLiteral(UnknownFieldPolicyItems, FQN.of('UnknownFieldPolicy'));
defineLiteral(CascadeActionItems, FQN.of('CascadeAction'));
defineLiteral(EntityEventItems, FQN.of('EntityEvent'));
defineLiteral(JsonPatchOpItems, FQN.of('JsonPatchOp'));
defineLiteral(FilterOpItems, FQN.of('FilterOp'));
defineLiteral(LookupKeyItems, FQN.of('LookupKey'));
defineLiteral(ReportFnItems, FQN.of('ReportFn'));
defineLiteral(SearchLevelItems, FQN.of('SearchLevel'));
defineLiteral(EntityReadKindItems, FQN.of('EntityReadKind'));
defineLiteral(EntityTraitItems, FQN.of('EntityTrait'));
