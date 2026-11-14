import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/entity-clickhouse', () => import('@leyyo/entity-clickhouse'));
