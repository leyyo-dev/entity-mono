// The entry point imports this module before any other code of the package, so a second copy
// fails here, before it touches the shared registries. @leyyo/core comes first: it loads the
// Symbol.metadata polyfill the decorators of the package need.
import { packageAssets, packageGuard } from '@leyyo/core';

// Its texts are in assets/i18n next to this file.
packageGuard.register('@leyyo/entity', import.meta.url);
// @leyyo/entity-types has no guard (its only runtime code is its literal lists); its texts are
// found from here.
packageAssets.add('@leyyo/entity-types', import.meta.resolve('@leyyo/entity-types'));
