// leyyo-define:literal
const ITEMS = ['kept', 'held', 'failed'] as const;
/**
 * Why an erasure left a record: the entity keeps it (`onErase: 'keep'`), a hold is on it
 * (`recordHolds`), or it failed. Only the last two are worth asking for again.
 */
export type ErasureLeft = (typeof ITEMS)[number];
/** Every value of `ErasureLeft`. */
export const ErasureLeftItems: readonly [ErasureLeft, ...ErasureLeft[]] = ITEMS;
