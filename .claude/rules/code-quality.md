---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.mjs"
  - "**/*.swift"
---
<!-- Generated from .agents/rules. Do not edit. -->

# Code quality rules

- Errors in TypeScript are `Schema.TaggedError` values in the Effect error channel. Do not use `throw`, `try`, or plain `Error`. Plain Node scripts under `scripts/*.mjs` are exempt from Effect error types.
- No `any`, no `as` type assertions, explicit return types on exported functions, arrow functions, and named exports only (default exports only where Alchemy, Vite+, oxlint, or commitlint requires one).
- `tsrs` through `pnpm check` (`vp check --deny-warnings`) is the type gate. `tsc` is not a gate.
- Pin exact dependency versions. Keep `effect`, `alchemy`, and `@alchemy.run/*` aligned in the `pnpm-workspace.yaml` catalog.
- Write comments for a reader who did not see the session. Never add narration ("here we...") or edit-history ("previously this...") comments, and never use em-dashes.
- Run `pnpm verify:fast` during development and `pnpm verify:full` before review.
