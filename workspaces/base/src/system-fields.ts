/**
 * Fields the repository writes. They are never relations or enums of the entity, so no source
 * change ever rewrites them; isolation fields stay `{ id }` as written.
 */
export const SYSTEM_FIELDS: readonly string[] = [
  'id',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
];
