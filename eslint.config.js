import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

/**
 * The point of this config is to catch bugs `tsc` cannot, not to relitigate the
 * codebase's style. Anything that fires in the hundreds on existing, working
 * code is off — a lint nobody can run clean is a lint nobody runs.
 */
export default tseslint.config(
  { ignores: ['dist', 'dev-dist', 'coverage', 'node_modules', '*.config.js'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      // ── Hooks ──────────────────────────────────────────────────────────
      // The one that catches real crashes: a hook after an early return
      // changes the hook count between renders. It found the Toolbar bug.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/set-state-in-effect': 'warn',

      // react-hooks v7 ships the React Compiler rule set. This app is
      // deliberately imperative where it matters — swipe transforms written
      // straight to the DOM, window globals the virtualizer needs, refs driven
      // from event handlers (all documented in CLAUDE.md) — so these fire on
      // architecture, not on defects. Revisit if the compiler is ever adopted.
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/static-components': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/incompatible-library': 'off',

      // ── TypeScript ─────────────────────────────────────────────────────
      // `any` is load-bearing at the TipTap and CR-SQLite boundaries, where the
      // upstream types are either absent or wrong. tsc in strict mode covers
      // the rest; 287 errors here would just train everyone to ignore output.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],

      // `catch { /* ignore quota errors */ }` is an idiom here, not an oversight.
      'no-empty': ['error', { allowEmptyCatch: true }],

      // Fires on `let x = <default>; try { x = … } catch { … }`, which is the
      // house style for "parse this, fall back if it throws". Every one of its
      // hits was that pattern, correctly written — no defects, so it is noise.
      'no-useless-assignment': 'off',

      // Wants `new Error(msg, { cause })`, which needs lib ES2022; tsconfig
      // targets ES2020, so the fix it asks for does not typecheck. Turn this
      // back on if the target is ever raised.
      'preserve-caught-error': 'off',

      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
);
