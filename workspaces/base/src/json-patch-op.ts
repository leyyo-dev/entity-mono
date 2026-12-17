// leyyo-define:literal
const ITEMS = ['add', 'remove', 'replace', 'move', 'copy', 'test'] as const;
/** The operation of a JSON Patch (RFC 6902 section 4): what one member of the document does. */
export type JsonPatchOp = (typeof ITEMS)[number];
/** Every value of `JsonPatchOp`. */
export const JsonPatchOpItems: readonly [JsonPatchOp, ...JsonPatchOp[]] = ITEMS;
