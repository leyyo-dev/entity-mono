// leyyo-define:literal
const ITEMS = ['high', 'middle'] as const;
/**
 * How much a field weighs in search: the lookup search (autosuggest) looks at `high` and `middle`
 * fields only, a list search at every text of the record (the others are low).
 */
export type SearchLevel = (typeof ITEMS)[number];
/** Every value of `SearchLevel`. */
export const SearchLevelItems: readonly [SearchLevel, ...SearchLevel[]] = ITEMS;
