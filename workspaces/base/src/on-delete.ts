// samet-define:literal
const ITEMS = ['keep', 'mark', 'cascade'] as const;
/** What a deleted source does to an owner that embeds it: nothing, mark the portion, or delete the owner too. */
export type OnDelete = (typeof ITEMS)[number];
/** Every value of `OnDelete`. */
export const OnDeleteItems: readonly [OnDelete, ...OnDelete[]] = ITEMS;
