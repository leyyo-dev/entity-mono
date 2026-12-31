import './leyyo/guard.ts';
import './stereotypes.ts';
import './literals.ts';

export { IgnoreAudit } from './ignore-audit.ts';
export {
  Clonable,
  DataSubject,
  type DataSubjectOptions,
  IgnoreHistory,
  KeepHistory,
  MaskHistory,
  type KeepHistoryOptions,
  Immutable,
  DateParts,
  Encrypted,
  Derived,
  Entity,
  EntityObserver,
  EntityPart,
  Enum,
  Exchange,
  Filterable,
  I18n,
  InEvent,
  InList,
  InLookup,
  PlainId,
  Polymorphic,
  FileRelation,
  Inverse,
  Relation,
  Rollup,
  Search,
  Sortable,
  systemFieldsOf,
  Unique,
  Units,
  type DerivedDefinition,
  type DerivedOptions,
  type EntityDocument,
  type EntityObserverOptions,
  type EntityOptions,
  type EntityPartOptions,
  type LookupCompute,
  type EnumDefinition,
  type EnumOptions,
  type ExchangeOptions,
  type UnitsOptions,
  type EncryptedOptions,
  type FilterableOptions,
  type PolymorphicOptions,
  type FileRelationOptions,
  type InverseDefinition,
  type RelationDefinition,
  type RelationOptions,
  type RollupDefinition,
  type RollupOptions,
  type UniqueOptions,
} from './decorators.ts';
export type {
  RecordBeforeHookContext,
  RecordHookContext,
  RecordHooks,
  RecordWriteHookContext,
} from './record-hooks.ts';
export {
  EntityNotification,
  type NotificationChannel,
  type NotificationContent,
  type NotificationDelivery,
  type NotificationRecipient,
} from './entity-notification.ts';
export { notifier, NOTIFICATION_TOPIC, type Notifier } from './notifier.ts';
export {
  InboxNotificationChannel,
  type InboxNotification,
  type InboxRecipient,
  type InboxNotificationChannelOptions,
  type InboxWindow,
} from './inbox-notification-channel.ts';
export { SysUserDto } from './sys-user.dto.ts';
export {
  entityContext,
  type ContextReader,
  type EntityContext,
  type EntityContextOptions,
  type ExchangeSource,
} from './context.ts';
export { datePartsTool, type DatePartsTool } from './date-parts.ts';
export { unitTable, type UnitTable } from './unit-table.ts';
export {
  queryFilters,
  type QueryFilter,
  type QueryFilterAnswer,
  type QueryFilterQuestion,
  type QueryFilters,
  type QueryUse,
} from './query-filter.ts';
export { DerivedWhenItems, type DerivedWhen } from './derived-when.ts';
export { EntityTraitItems, type EntityTrait } from './entity-trait.ts';
export { ExchangeRateMissingError } from './errors/exchange-rate-missing.error.ts';
export { FilterFieldError } from './errors/filter-field.error.ts';
export { InvalidCodeError } from './errors/invalid-code.error.ts';
export { InvalidExchangeError } from './errors/invalid-exchange.error.ts';
export { InvalidUnitError } from './errors/invalid-unit.error.ts';
export { InvalidFilterError } from './errors/invalid-filter.error.ts';
export { InvalidPageTokenError } from './errors/invalid-page-token.error.ts';
export { ReportSyntaxError } from './errors/report-syntax.error.ts';
export { InvalidRefError } from './errors/invalid-ref.error.ts';
export { AcrossDeniedError } from './errors/across-denied.error.ts';
export { IsolationMissingError } from './errors/isolation-missing.error.ts';
export { RollupIsolationDeniedError } from './errors/rollup-isolation-denied.error.ts';
export { RollupIsolationMissingError } from './errors/rollup-isolation-missing.error.ts';
export { RecordNotFoundError } from './errors/record-not-found.error.ts';
export { RecordOutOfReachError } from './errors/record-out-of-reach.error.ts';
export { RecordActionDeniedError } from './errors/record-action-denied.error.ts';
export { StateTransitionDeniedError } from './errors/state-transition-denied.error.ts';
export { RawDeniedError } from './errors/raw-denied.error.ts';
export { RecordInUseError } from './errors/record-in-use.error.ts';
export { RecordHeldError } from './errors/record-held.error.ts';
export { RecordHoldsUnknownError } from './errors/record-holds-unknown.error.ts';
export { RelationNotFoundError } from './errors/relation-not-found.error.ts';
export { RevisionConflictError } from './errors/revision-conflict.error.ts';
export { RevisionRequiredError } from './errors/revision-required.error.ts';
export { UniqueConflictError } from './errors/unique-conflict.error.ts';
export { BulkStalledError } from './errors/bulk-stalled.error.ts';
export { BulkUnreadableError } from './errors/bulk-unreadable.error.ts';
export { RecordBehindError } from './errors/record-behind.error.ts';
export { NotificationUncertainError } from './errors/notification-uncertain.error.ts';
export { OutboxHandlerFailedError } from './errors/outbox-handler-failed.error.ts';
export { WorkerStoppedError } from './errors/worker-stopped.error.ts';
export { FieldNotWritableError } from './errors/field-not-writable.error.ts';
export { UnknownFieldError } from './errors/unknown-field.error.ts';
export { ReservedIdError } from './errors/reserved-id.error.ts';
export { JsonPatchMalformedError } from './errors/json-patch-malformed.error.ts';
export { JsonPatchTargetMissingError } from './errors/json-patch-target-missing.error.ts';
export { JsonPatchTestFailedError } from './errors/json-patch-test-failed.error.ts';
export { JsonPatchTooLargeError } from './errors/json-patch-too-large.error.ts';
export { EntityGraph, type GraphEdge, type GraphPath } from './graph.ts';
export {
  type EntityMeta,
  type FileField,
  entityMeta,
  type DerivedField,
  type RollupField,
  type EntityDefinition,
  type EntityField,
  type EntityFieldPart,
  type EntityTexts,
  type EnumField,
  type FieldFlags,
  type RefFieldNode,
  type RefShape,
  type InverseField,
  type PolymorphicField,
  type RelationField,
} from './meta.ts';
export {
  polymorphicParents,
  type ParentOwner,
  type ParentRef,
  type PolymorphicParents,
} from './polymorphic-parents.ts';
export { OnDeleteItems, type OnDelete } from './on-delete.ts';
export { entityNames, LOOKUP_CHANGED_SUFFIX } from './entity-names.ts';
export { entityEventCheck, type EntityEventCheck } from './entity-event-check.ts';
export { EntityEventItems, type EntityEvent } from './entity-event.ts';
export {
  EVENT_ID_HEADER,
  ENTITY_TOPICS,
  type EntityEventData,
  type EntityLifecycleNeed,
  type LifecycleEvent,
  type HistoryValue,
  type ExchangeEventData,
  type FileChange,
  type FileOwnerRef,
  type FilesEventData,
  type OutboxEvent,
  type OutboxEventMeta,
  type OutboxHandler,
  type RecordOutboxEvent,
  type SchemaEventData,
} from './outbox.ts';
export { RefModeItems, type RefMode } from './ref-mode.ts';
export {
  RelationKindItems,
  RelationRoleItems,
  type RelationKind,
  type RelationRole,
} from '@leyyo/entity-types';
export { CascadeActionItems, type CascadeAction } from './cascade-action.ts';
export {
  Repo,
  type BulkOptions,
  type InternalListWindow,
  type BulkProgress,
  type AcrossOptions,
  type AcrossView,
  type CacheClearScope,
  type EntityIsolation,
  type InsertOptions,
  type ListWindow,
  type ActionRules,
  type SetInternalOptions,
  type DeleteOptions,
  type InternalCondition,
  type RepoOptions,
  type RepoStorage,
  type StoredRecord,
  type UpdateOptions,
} from './repo.ts';
export {
  entitySchema,
  type EntitySchema,
  type EntitySchemaCollection,
  type EntitySchemaOptions,
  type EntityUniqueIndex,
  type InternalPathIndex,
} from './entity-schema.ts';
export { EntitySchemaConfig } from './config/entity-schema.config.ts';
export { EntitySchemaHost } from './entity-schema.host.ts';
export { reportYaml, type ReportQuery, type ReportYaml } from './report-yaml.ts';
export { mergePatch, type MergePatch } from './merge-patch.ts';
export { jsonPatch, type JsonPatch, type JsonPatchOperation } from './json-patch.ts';
export { JsonPatchOpItems, type JsonPatchOp } from './json-patch-op.ts';
export { repositories, type Repositories } from './repositories.ts';
export type { EntityTransaction, EntityTransactionOptions } from './entity-transaction.ts';
export { recordFeeds, type RecordFeeds } from './record-feeds.ts';
export {
  entityCacheClearer,
  type EntityCacheClear,
  type EntityCacheClearer,
} from './entity-cache-clear.ts';
export {
  recordHolds,
  type RecordHold,
  type RecordHoldChange,
  type RecordHoldRelease,
  type RecordHolds,
} from './record-hold.ts';
export { OnEraseItems, type OnErase } from './on-erase.ts';
export { ErasureLeftItems, type ErasureLeft } from './erasure-left.ts';
export { ErasureSettings } from './erasure.settings.ts';
export type { ErasePlan, EraseWork } from './erase-plan.ts';
export {
  erasure,
  type Eraser,
  type Erasure,
  type ErasureLeftover,
  type ErasureReport,
  type ErasureRequest,
  type ErasureResult,
} from './erasure.ts';
export { RecordHoldSettings } from './record-hold.settings.ts';
export { EntityCacheSettings } from './entity-cache.settings.ts';
export {
  lookupSources,
  type LookupSource,
  type LookupSources,
  type RemoteLookupSource,
  type RemoteOptions,
  type RollupRequest,
  type RollupValue,
} from './relations.ts';
export { RelationSettings } from './relation.settings.ts';
export {
  entityFiles,
  type EntityFileHook,
  type EntityFileItem,
  type EntityFileHooks,
  type EntityFiles,
} from './file-relations.ts';
export { EntityLookupListener } from './lookup-listener.ts';
export { EntityWorker, type EntityWorkerOptions } from './worker.ts';
export { EntitySearchFeeder } from './feeder.ts';
export { EntityHookHost } from './hook-host.ts';
export { EntityRepoHost } from './repo-host.ts';
export { EntitySourceHost } from './entity-source.host.ts';
export { EntityReadKindItems, type EntityReadKind } from './entity-read-kind.ts';
export {
  EntityReadHost,
  type EntityRead,
  type EntityReadHealth,
  type EntityReadNeed,
  type EntityReadsData,
} from './entity-reads.ts';
export { LostClearHost } from './lost-clears.ts';
export { EntityLoopHost, entityLoops, type EntityLoop, type EntityLoops } from './loop-host.ts';
export {
  entities,
  type EntityAnnounced,
  type EntityDocumentKey,
  type EntityHook,
  type EntityHookOptions,
  type EntityHooks,
  type EntityHooksLeyyo,
  type EntityIdSearch,
  type EntityIdSearchResult,
  type EntityFieldHistory,
  type EntityModelInfo,
  type EntityRelationInfo,
  type EntitySearchDocument,
} from './search.ts';
export {
  searchIndexHook,
  type SearchIndexHook,
  type SearchIndexHookOptions,
  type SearchTombstonePurgeOptions,
  type SearchTombstones,
  type SearchWriteTurn,
} from './search-index-hook.ts';
export { TrashSettings } from './trash.settings.ts';
export { RevisionSettings } from './revision.settings.ts';
export { WorkerSettings } from './worker.settings.ts';
export { sysUserUpgrade, type SysUserUpgradeOptions } from './sys-user-upgrade.ts';
export {
  clients,
  users,
  type SysUserHook,
  type SysUserHooks,
  type SysUserHooksLeyyo,
} from './sys-user-hooks.ts';
export { UnknownFieldPolicyItems, type UnknownFieldPolicy } from './unknown-field-policy.ts';
export { TextSettings } from './text.settings.ts';
export {
  EntityTextListener,
  type EntityTextListenerOptions,
  type ResourceTextChannel,
} from './text-listener.ts';
export { EntityView, entityViews, type EntityViews, type EntityViewSpec } from './entity-view.ts';
export { EntityViewSettings } from './entity-view.settings.ts';
