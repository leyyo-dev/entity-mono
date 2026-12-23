import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The packages the package.json of this package names, by section. */
const manifest = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string> | undefined>;

const RUNTIME_SECTIONS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

/** Every module the source of the package imports, statically or dynamically. */
function sourceImports(): string[] {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  return fs
    .readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) =>
      [
        ...fs
          .readFileSync(path.join(src, f), 'utf8')
          .matchAll(/from '([^']+)'|import\('([^']+)'\)|require\('([^']+)'\)/g),
      ].map((m) => m[1] ?? m[2] ?? m[3] ?? ''),
    );
}

describe('the package', () => {
  test('[entity-t749] never imports @leyyo/file: a dev dependency of the tests only', () => {
    for (const spec of sourceImports()) {
      assert.ok(!spec.startsWith('@leyyo/file'), spec);
    }
    for (const section of RUNTIME_SECTIONS) {
      assert.equal(manifest[section]?.['@leyyo/file'], undefined, section);
    }
    assert.notEqual(manifest['devDependencies']?.['@leyyo/file'], undefined);
  });

  test('[entity-t750] never depends on @leyyo/app-infra, in no section and no import', () => {
    for (const section of [...RUNTIME_SECTIONS, 'devDependencies']) {
      assert.equal(manifest[section]?.['@leyyo/app-infra'], undefined, section);
    }
    for (const spec of sourceImports()) {
      assert.ok(!spec.startsWith('@leyyo/app-infra'), spec);
    }
  });
});

describe('the tests of the package', () => {
  test('[entity-t1094] every test file that opens a store of the run records its run: openStores and useStoreRun go together', () => {
    const folder = fileURLToPath(new URL('.', import.meta.url));
    const files = fs
      .readdirSync(folder)
      .filter((f) => f.endsWith('.test.ts') && f !== 'package.test.ts')
      .map((f) => ({ name: f, text: fs.readFileSync(path.join(folder, f), 'utf8') }));
    const opening = files.filter((f) => f.text.includes('openStores(')).map((f) => f.name);
    const recording = files.filter((f) => f.text.includes('useStoreRun()')).map((f) => f.name);
    assert.ok(opening.length > 0);
    assert.deepEqual(recording, opening);
  });
});
