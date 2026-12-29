// leyyo-define:literal
const ITEMS = ['keep', 'mark', 'cascade', 'restrict'] as const;
/**
 * What a deleted source does to an owner that embeds it: nothing, mark the ref, delete the owner
 * too, or refuse the delete while a live owner names the source (`RecordInUseError`).
 */
export type OnDelete = (typeof ITEMS)[number];
/** Every value of `OnDelete`. */
export const OnDeleteItems: readonly [OnDelete, ...OnDelete[]] = ITEMS;
