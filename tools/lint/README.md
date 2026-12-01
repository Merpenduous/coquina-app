# Lint (audit item 13, 2026-12-01)

ESLint for `apps/mobile` and `packages/core`, with its own `package.json` and lock so the app's
`package-lock.json` (and with it the over-the-air runtime fingerprint) never changes for a lint tool.

    npm ci --prefix tools/lint
    npx --prefix tools/lint eslint -c tools/lint/eslint.config.mjs .

A relaxed start: the recommended rules, and the ones existing code breaks set to "warn" (99 warnings on
2026-12-01, 0 errors). CI fails on errors only. Tighten one rule at a time: fix its warnings, then make it an error.

Prettier: `.prettierrc.json` at the root holds the house settings; `.prettierignore` skips every file for now,
so nothing existing is reformatted. Opt a folder in by adding a `!folder/**` line there in its own PR.
