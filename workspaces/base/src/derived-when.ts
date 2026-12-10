// leyyo-define:literal
const ITEMS = ['insert', 'always', 'if-empty', 'read'] as const;
/**
 * When a derived field is computed: once on insert, whenever a source changes, only while it is
 * empty (all three stored), or while an answer is made, never stored (`read`).
 */
export type DerivedWhen = (typeof ITEMS)[number];
/** Every value of `DerivedWhen`. */
export const DerivedWhenItems: readonly [DerivedWhen, ...DerivedWhen[]] = ITEMS;
