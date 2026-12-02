import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  // Next 15 wrote `jsx: preserve` into tsconfig, which left the transformer on
  // the classic runtime and made any imported .tsx fail with `React is not
  // defined`; Next 16 writes `react-jsx`, and this keeps the suite independent
  // of which. Tests are still node-environment and .ts only, but a suite can
  // import a component and render it with react-dom/server. Vite 8 transforms
  // with Oxc, and ignores an `esbuild` block when `oxc` is in play.
  oxc: {
    jsx: { runtime: 'automatic' },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      // `server-only` is a webpack alias Next resolves at build time, not an
      // installed package, so a suite that imports a real server module -
      // `lib/rag/advice.ts`, say - cannot load without a stand-in. The eval
      // harness needs the same thing and its loader points at the same stub.
      'server-only': path.resolve(__dirname, 'scripts/eval/server-only-stub.mjs'),
    },
  },
  test: {
    environment: 'node',
    include: ['app/**/*.test.ts', 'lib/**/*.test.ts', 'tests/unit/**/*.test.ts'],
    globals: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      // Vitest 4 dropped `coverage.all` and by default reports only the files a
      // test happened to load, which would quietly shrink what the thresholds
      // below measure. These two lists keep the Vitest 2 scope: every source
      // file, untested ones included, less tests, typings, dot directories
      // (build output, local agent worktrees) and the vite, vitest and eslint
      // configs (309 files when this was written).
      include: ['**/*.{js,cjs,mjs,ts,cts,mts,jsx,tsx}'],
      exclude: [
        `${__dirname}/**/.*/**`,
        'coverage/**',
        'tests/**',
        '**/*.d.ts',
        '**/*.test.ts',
        '**/{vite,vitest,eslint}.config.*',
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        statements: 70,
        branches: 60,
      },
    },
  },
});
