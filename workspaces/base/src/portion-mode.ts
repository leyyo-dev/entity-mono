// leyyo-define:literal
const ITEMS = ['historical', 'current'] as const;
/** What happens to an embedded portion when its source changes: `historical` keeps it as written, `current` follows the source. */
export type PortionMode = (typeof ITEMS)[number];
/** Every value of `PortionMode`. */
export const PortionModeItems: readonly [PortionMode, ...PortionMode[]] = ITEMS;
