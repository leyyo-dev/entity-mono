import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/entity-dynamodb', () => import('@leyyo/entity-dynamodb'));
