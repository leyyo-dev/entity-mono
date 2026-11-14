import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/entity-mysql', () => import('@leyyo/entity-mysql'));
