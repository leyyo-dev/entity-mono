// leyyo-define:literal
const ITEMS = ['remove', 'anonymize', 'keep'] as const;
/**
 * What the erasure of a person does to a record about them (`@DataSubject`): removes it for good,
 * clears the person and the personal values in it, or keeps it as it is, for a stated reason.
 */
export type OnErase = (typeof ITEMS)[number];
/** Every value of `OnErase`. */
export const OnEraseItems: readonly [OnErase, ...OnErase[]] = ITEMS;
