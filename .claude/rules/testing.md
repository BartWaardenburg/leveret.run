---
paths:
  - "**/test/**"
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.test.mjs"
  - "swift/**/Tests/**"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Testing rules

- Run package unit tests with `pnpm test` (`vp test`). Each workspace package keeps its own `vite.config.ts`.
- Use `@effect/vitest` (`it.effect`, `it.scoped`) for Effect tests in TypeScript packages.
- For bug fixes, write a minimal reproduction test that fails before the fix.
- Exercise the owning production API or pure module instead of duplicating production logic in test helpers.
- Never commit private run exports, real athlete data, or personal e-mail addresses in test fixtures. Build synthetic forbidden strings from parts when testing content checks.
- Do not loosen assertions or add `.skip` or `.only` to make a suite pass.
