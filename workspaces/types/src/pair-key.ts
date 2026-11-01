// samet-define:literal
const ITEMS = ['name', 'icon', 'color', 'bgColor', 'url'] as const;
/** A field of a pair besides its id: the same set for every entity. */
export type PairKey = (typeof ITEMS)[number];
/** Every field of a pair besides its id. */
export const PairKeyItems: readonly [PairKey, ...PairKey[]] = ITEMS;
