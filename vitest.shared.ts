import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { defaultServerConditions, type Plugin } from 'vite';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

// Vite 8's Oxc transformer only transforms legacy (experimentalDecorators) decorators; it leaves
// standard TC39 decorators as they are and Node cannot run them.
// So .ts files are transformed with esbuild, which supports TC39 decorators.
const tc39Decorators: Plugin = {
  name: 'leyyo:tc39-decorators',
  enforce: 'pre',
  async transform(code, id) {
    if (!id.endsWith('.ts') || id.includes('/node_modules/')) {
      return null;
    }
    const result = await transform(code, {
      loader: 'ts',
      format: 'esm',
      target: 'es2025',
      sourcemap: true,
      // Keep function and class names (FQNs and error messages rely on them).
      keepNames: true,
      sourcefile: id,
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    });
    return { code: result.code, map: result.map };
  },
};

/** What a config tests: test files and the files counted in coverage, relative to its folder. */
interface LeyyoTestFiles {
  readonly include: readonly string[];
  readonly coverage: readonly string[];
  readonly coverageExclude?: readonly string[];
  /** The configs it runs as projects, each with its own conditions (the root's workspaces). */
  readonly projects?: readonly string[];
}

/**
 * The Vitest config of the root and of every workspace: TC39 decorators through esbuild, and
 * packages from their source (`--mode dist`: from the built dist/ output).
 */
export function defineLeyyoConfig(files: LeyyoTestFiles): ReturnType<typeof defineConfig> {
  return defineConfig(({ mode }): ViteUserConfig => {
    // The conditions Node itself has, so a test loads the file an application loads. `module` is a
    // bundler's: the AWS SDK points it at ESM files that import each other without extensions,
    // which Node cannot load. `module-sync` is Node's: without it Vite resolves `graphql` to its
    // CommonJS file while Node gives @leyyo/graphql the ES module, two realms (entity-t1093).
    const server = [...defaultServerConditions.filter((c) => c !== 'module'), 'module-sync'];
    const conditions = mode === 'dist' ? server : ['@leyyo/entity-mono', ...server];
    return {
      oxc: false,
      plugins: [tc39Decorators],
      resolve: { conditions },
      ssr: { resolve: { conditions, externalConditions: conditions } },
      test: {
        include: [...files.include],
        ...(files.projects === undefined ? {} : { projects: [...files.projects] }),
        exclude: ['**/node_modules/**', '**/dist/**', '**/src/assets/**'],
        // Console output only for failing tests; stdout is silenced in vitest.setup.ts.
        silent: 'passed-only',
        setupFiles: [fileURLToPath(new URL('vitest.setup.ts', import.meta.url))],
        reporters: ['tree'],
        environment: 'node',
        globals: false,
        restoreMocks: true,
        coverage: {
          provider: 'v8',
          include: [...files.coverage],
          exclude: ['**/src/assets/**', ...(files.coverageExclude ?? [])],
          reporter: ['text', 'html', 'lcov'],
          thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
        },
      },
    };
  });
}
