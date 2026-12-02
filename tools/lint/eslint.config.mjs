// ESLint for the app and its shared core (audit item 13, 2026-12-01). Run from the repo root: see README.md here. A relaxed start: the recommended rules, with
// the ones existing code breaks set to "warn" so CI stays green; tighten one rule at a time in later PRs.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**', 'apps/mobile/android/**', 'apps/mobile/ios/**', '**/.expo/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    // Broken by existing code on 2026-12-01: warnings, not errors, until each is cleaned up.
    rules: {
      'react-hooks/rules-of-hooks': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      'no-useless-assignment': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      'no-irregular-whitespace': 'warn',
      '@typescript-eslint/no-this-alias': 'warn',
      'preserve-caught-error': 'warn',
      'no-control-regex': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
      'no-loss-of-precision': 'warn',
    },
  },
  // The minimum-version gate (2026-12-02): every callable goes through src/services/callables.ts, which adds the build
  // to the request and turns the server's "update required" into the update screen.
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    ignores: ['apps/mobile/src/services/callables.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: '@react-native-firebase/functions', message: "Import getFunctions / httpsCallable from src/services/callables.ts (it adds the app's build to every request)." }] }],
    },
  },
);
