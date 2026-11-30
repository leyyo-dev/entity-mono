// leyyo-define:literal
const ITEMS = ['historical', 'current'] as const;
/** What happens to an embedded ref when its source changes: `historical` keeps it as written, `current` follows the source. */
export type RefMode = (typeof ITEMS)[number];
/** Every value of `RefMode`. */
export const RefModeItems: readonly [RefMode, ...RefMode[]] = ITEMS;
