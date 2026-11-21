// leyyo-define:literal
const ITEMS = ['preserve', 'strip', 'reject'] as const;
/** What the repository does with stored fields the entity does not declare: keep them, drop them on write, or refuse the write. */
export type UnknownFieldPolicy = (typeof ITEMS)[number];
/** Every value of `UnknownFieldPolicy`. */
export const UnknownFieldPolicyItems: readonly [UnknownFieldPolicy, ...UnknownFieldPolicy[]] =
  ITEMS;
