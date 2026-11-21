// leyyo-define:literal
const ITEMS = ['insert', 'always', 'if-empty'] as const;
/** When a derived field is computed: once on insert, whenever a source changes, or only while it is empty. */
export type DerivedWhen = (typeof ITEMS)[number];
/** Every value of `DerivedWhen`. */
export const DerivedWhenItems: readonly [DerivedWhen, ...DerivedWhen[]] = ITEMS;
