// leyyo-define:literal
const ITEMS = ['trash', 'remove'] as const;
/** What a cascade does to the owners of a source: mark them deleted too, or delete them for good. */
export type CascadeAction = (typeof ITEMS)[number];
/** Every value of `CascadeAction`. */
export const CascadeActionItems: readonly [CascadeAction, ...CascadeAction[]] = ITEMS;
