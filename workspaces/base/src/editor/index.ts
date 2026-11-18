// The editor entry of @leyyo/entity, loaded by @leyyo/cli-ts through "leyyo": { "editor" } of the
// package.json. It runs inside the editor's tsserver: no import of the package's runtime (no guard,
// no @leyyo/core), only the AST it is given.
export { entityEditor as editor } from './entity-editor.ts';
