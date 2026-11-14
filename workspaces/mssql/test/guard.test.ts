import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/entity-mssql', () => import('@leyyo/entity-mssql'));
